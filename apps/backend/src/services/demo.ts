import { randomUUID } from "node:crypto";
import { logger } from "../logger.js";
import { Assessment, type AssessmentDoc } from "../models/index.js";
import type { AnalysisService } from "./analysis.js";
import type { ChainService } from "./chain.js";
import { addReadings } from "./readings.js";
import { createShipment } from "./shipments.js";

export type StepStatus = "pending" | "running" | "done" | "failed" | "skipped" | "waiting";

export interface DemoStep {
  key: string;
  title: string;
  status: StepStatus;
  detail?: string;
  data?: Record<string, unknown>;
}

export interface DemoRun {
  id: string;
  status: "running" | "completed" | "failed";
  startedAt: string;
  finishedAt?: string;
  shipmentId?: string;
  criticalAssessmentId?: string;
  steps: DemoStep[];
}

const NORMAL_SERIES = [4.5, 5.2, 4.9, 5.1, 4.8, 5.0];

/**
 * The required end-to-end scenario. Sensor data is SIMULATED; on-chain steps are only marked done
 * when the backend has observed the real transaction/log (see AlertService). When the chain is
 * disabled or a hop is not configured, the step is reported as skipped — never as success.
 */
export class DemoService {
  private runs = new Map<string, DemoRun>();
  private active: string | null = null;

  constructor(
    private readonly analysis: AnalysisService,
    private readonly chain: ChainService,
  ) {}

  get(id: string) {
    return this.runs.get(id) ?? null;
  }

  latest() {
    return [...this.runs.values()].at(-1) ?? null;
  }

  start(): DemoRun {
    if (this.active) {
      const run = this.runs.get(this.active);
      if (run?.status === "running") return run;
    }
    const run: DemoRun = {
      id: randomUUID(),
      status: "running",
      startedAt: new Date().toISOString(),
      steps: [
        ["create", "Create shipment “Vaccine Shipment 001” (2 °C – 8 °C)"],
        ["normal", "Generate normal sensor readings (simulated)"],
        ["analyzeNormal", "AI analysis of normal conditions"],
        ["excursion", "Generate 7.5 °C then 9.2 °C readings (simulated)"],
        ["analyzeCritical", "AI analysis with history → CRITICAL"],
        ["origin", "ShipmentRiskDetected emitted on origin chain"],
        ["reactive", "Reactive contract react() → callback requested"],
        ["destination", "ShipmentRegistry updated on destination chain"],
      ].map(([key, title]) => ({ key: key!, title: title!, status: "pending" as StepStatus })),
    };
    this.runs.set(run.id, run);
    this.active = run.id;
    void this.execute(run).catch((err) => {
      logger.error({ err: String(err) }, "demo run failed");
      run.status = "failed";
      run.finishedAt = new Date().toISOString();
      const cur = run.steps.find((s) => s.status === "running" || s.status === "waiting");
      if (cur) Object.assign(cur, { status: "failed", detail: err instanceof Error ? err.message : String(err) });
    });
    return run;
  }

  private step(run: DemoRun, key: string, patch: Partial<DemoStep>) {
    const s = run.steps.find((x) => x.key === key)!;
    Object.assign(s, patch);
  }

  private async execute(run: DemoRun) {
    this.step(run, "create", { status: "running" });
    const shipment = await createShipment(
      {
        name: "Vaccine Shipment 001",
        shipmentType: "VACCINE",
        origin: "Distribution Centre A",
        destination: "Regional Clinic B",
        minTemp: 2,
        maxTemp: 8,
        minHumidity: 20,
        maxHumidity: 80,
        maxExcursionMinutes: 30,
        alertThreshold: "CRITICAL",
      },
      this.chain,
    );
    run.shipmentId = shipment._id.toHexString();
    this.step(run, "create", {
      status: "done",
      detail: `code ${shipment.code}`,
      data: { shipmentId: run.shipmentId, onchainShipmentId: shipment.onchain?.shipmentIdBytes32 },
    });

    this.step(run, "normal", { status: "running" });
    const start = Date.now() - (NORMAL_SERIES.length + 2) * 5 * 60_000;
    await addReadings(
      shipment,
      NORMAL_SERIES.map((t, i) => ({
        temperature: t,
        humidity: 55 + (i % 3),
        timestamp: new Date(start + i * 5 * 60_000),
        sensorId: "SIM-DEMO-1",
      })),
      { simulated: true, mode: "normal" },
    );
    this.step(run, "normal", { status: "done", detail: NORMAL_SERIES.map((t) => `${t}°C`).join(", ") });

    this.step(run, "analyzeNormal", { status: "running" });
    const n = await this.analysis.analyze(run.shipmentId);
    this.step(run, "analyzeNormal", {
      status: n.assessment.riskLevel === "NORMAL" ? "done" : "failed",
      detail: `${n.assessment.riskLevel} (score ${n.assessment.riskScore}) via ${n.assessment.source}`,
      data: { assessmentId: n.assessment._id.toHexString() },
    });

    this.step(run, "excursion", { status: "running" });
    const tail = start + NORMAL_SERIES.length * 5 * 60_000;
    await addReadings(
      shipment,
      [
        { temperature: 7.5, humidity: 58, timestamp: new Date(tail), sensorId: "SIM-DEMO-1" },
        { temperature: 9.2, humidity: 60, timestamp: new Date(tail + 5 * 60_000), sensorId: "SIM-DEMO-1" },
      ],
      { simulated: true, mode: "critical" },
    );
    this.step(run, "excursion", { status: "done", detail: "7.5°C, 9.2°C" });

    this.step(run, "analyzeCritical", { status: "running" });
    const c = await this.analysis.analyze(run.shipmentId);
    run.criticalAssessmentId = c.assessment._id.toHexString();
    this.step(run, "analyzeCritical", {
      status: c.assessment.riskLevel === "CRITICAL" ? "done" : "failed",
      detail: `${c.assessment.riskLevel} (score ${c.assessment.riskScore}) via ${c.assessment.source}; on-chain: ${c.assessment.onchain?.status}`,
      data: { assessmentId: run.criticalAssessmentId },
    });

    if (!this.chain.enabled) {
      for (const k of ["origin", "reactive", "destination"])
        this.step(run, k, { status: "skipped", detail: "CHAIN_MODE=disabled — off-chain simulation only" });
      return this.finish(run, "completed");
    }

    // Wait for the background submission + tracker to observe each hop (real chain data only).
    this.step(run, "origin", { status: "waiting" });
    await c.submission;
    const deadline = Date.now() + 15 * 60_000;
    while (Date.now() < deadline) {
      const a = (await Assessment.findById(run.criticalAssessmentId).lean()) as AssessmentDoc | null;
      const o = a?.onchain;
      if (!o) break;
      if (o.status === "CONFIRMED") {
        this.step(run, "origin", { status: "done", detail: o.origin?.txHash ?? "", data: { txHash: o.origin?.txHash } });
      } else if (o.status === "FAILED" && (o.attempts ?? 0) >= 3) {
        this.step(run, "origin", { status: "failed", detail: o.error ?? "submission failed" });
        return this.finish(run, "failed");
      } else if (["COOLDOWN_SKIPPED", "NOT_REQUIRED"].includes(o.status)) {
        this.step(run, "origin", { status: "skipped", detail: o.status });
        return this.finish(run, "completed");
      }
      for (const [key, hop] of [
        ["reactive", o.reactive],
        ["destination", o.destination],
      ] as const) {
        if (!hop || o.status !== "CONFIRMED") continue;
        if (hop.status === "DONE") this.step(run, key, { status: "done", detail: hop.txHash ?? "", data: { txHash: hop.txHash } });
        else if (hop.status === "NOT_CONFIGURED") this.step(run, key, { status: "skipped", detail: "not configured" });
        else if (hop.status === "TIMEOUT") this.step(run, key, { status: "failed", detail: "not observed before timeout" });
        else this.step(run, key, { status: "waiting", detail: "watching chain logs…" });
      }
      const done = run.steps.slice(-3).every((s) => ["done", "skipped", "failed"].includes(s.status));
      if (done) return this.finish(run, run.steps.some((s) => s.status === "failed") ? "failed" : "completed");
      await new Promise((r) => setTimeout(r, 3_000));
    }
    return this.finish(run, "failed");
  }

  private finish(run: DemoRun, status: DemoRun["status"]) {
    run.status = status;
    run.finishedAt = new Date().toISOString();
    this.active = null;
  }
}
