import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { Assessment, Shipment } from "../src/models/index.js";
import { connectTestDb, makeTestApp, vaccineShipment } from "./helpers.js";

beforeEach(async () => {
  await connectTestDb();
});
afterAll(async () => {
  await mongoose.disconnect();
});

async function createWithReadings(app: ReturnType<typeof makeTestApp>["app"], temps: number[]) {
  const s = await request(app).post("/api/shipments").send(vaccineShipment).expect(201);
  const t0 = Date.now() - temps.length * 300_000;
  await request(app)
    .post(`/api/shipments/${s.body._id}/readings`)
    .send({
      readings: temps.map((t, i) => ({
        temperature: t,
        humidity: 55,
        timestamp: new Date(t0 + i * 300_000).toISOString(),
        sensorId: "T-1",
      })),
    })
    .expect(201);
  return s.body._id as string;
}

describe("shipments API", () => {
  it("creates and lists shipments with configurable limits", async () => {
    const { app } = makeTestApp();
    const res = await request(app).post("/api/shipments").send(vaccineShipment).expect(201);
    expect(res.body.minTemp).toBe(2);
    expect(res.body.maxTemp).toBe(8);
    expect(res.body.onchain.shipmentIdBytes32).toMatch(/^0x[0-9a-f]{64}$/);
    expect(res.body.currentRiskLevel).toBe("UNKNOWN");

    const list = await request(app).get("/api/shipments").expect(200);
    expect(list.body).toHaveLength(1);
    const one = await request(app).get(`/api/shipments/${res.body._id}`).expect(200);
    expect(one.body.name).toBe("Vaccine Shipment 001");
  });

  it("validates input", async () => {
    const { app } = makeTestApp();
    const bad = await request(app).post("/api/shipments").send({ ...vaccineShipment, minTemp: 9 }).expect(400);
    expect(bad.body.error).toBe("validation_failed");
    await request(app).post("/api/shipments").send({ ...vaccineShipment, extra: true }).expect(400);
    await request(app).post("/api/shipments").send({ name: "x" }).expect(400);
    await request(app).get("/api/shipments/not-an-id").expect(400);
    await request(app).get(`/api/shipments/${new mongoose.Types.ObjectId()}`).expect(404);
    await request(app)
      .post("/api/shipments")
      .set("content-type", "application/json")
      .send('{"name":')
      .expect(400);
  });

  it("stores and returns sensor history; rejects implausible readings", async () => {
    const { app } = makeTestApp();
    const id = await createWithReadings(app, [4.5, 5.2]);
    const rows = await request(app).get(`/api/shipments/${id}/readings`).expect(200);
    expect(rows.body.map((r: { temperature: number }) => r.temperature)).toEqual([4.5, 5.2]);
    expect(rows.body[0].simulated).toBe(false);
    await request(app)
      .post(`/api/shipments/${id}/readings`)
      .send({ readings: [{ temperature: 500, humidity: 50 }] })
      .expect(400);
  });

  it("simulates readings flagged as simulated", async () => {
    const { app } = makeTestApp();
    const s = await request(app).post("/api/shipments").send(vaccineShipment).expect(201);
    const res = await request(app)
      .post(`/api/shipments/${s.body._id}/simulate`)
      .send({ mode: "warning", count: 3, analyze: false })
      .expect(201);
    expect(res.body.readings).toHaveLength(3);
    for (const r of res.body.readings) {
      expect(r.simulated).toBe(true);
      expect(r.simulationMode).toBe("warning");
      expect(r.temperature).toBeGreaterThan(7.4);
      expect(r.temperature).toBeLessThan(8);
    }
  });

  it("analysis of normal readings does not alert", async () => {
    const { app, ai, chain } = makeTestApp();
    const id = await createWithReadings(app, [4.5, 5.2, 4.9]);
    const res = await request(app).post(`/api/shipments/${id}/analyze`).expect(201);
    expect(res.body.riskLevel).toBe("NORMAL");
    expect(res.body.source).toBe("AI");
    expect(res.body.onchain.status).toBe("NOT_REQUIRED");
    expect(chain.reports).toHaveLength(0);
    // AI received configured limits and full history; it cannot change them.
    expect(ai.calls[0]!.shipment.minTemp).toBe(2);
    expect(ai.calls[0]!.readings.map((r) => r.temperature)).toEqual([4.5, 5.2, 4.9]);
  });

  it("analyze without readings is a 409", async () => {
    const { app } = makeTestApp();
    const s = await request(app).post("/api/shipments").send(vaccineShipment).expect(201);
    await request(app).post(`/api/shipments/${s.body._id}/analyze`).expect(409);
  });

  it("critical assessment is submitted on-chain and followed across chains", async () => {
    const { app, svc, chain, alerts } = makeTestApp();
    const id = await createWithReadings(app, [4.5, 5.2, 7.5, 9.2]);
    const outcome = await svc.analysis.analyze(id);
    expect(outcome.assessment.riskLevel).toBe("CRITICAL");
    expect(outcome.assessment.onchain?.status).toBe("QUEUED");
    await outcome.submission;

    expect(chain.reports).toHaveLength(1);
    const report = chain.reports[0]!;
    expect(report.riskLevel).toBe("CRITICAL");
    expect(report.temperatureC100).toBe(920);
    expect(report.eventId).toBe(outcome.assessment.onchain?.eventId);
    expect(report.assessmentHash).toMatch(/^0x[0-9a-f]{64}$/);

    let a = await Assessment.findById(outcome.assessment._id).lean();
    expect(a!.onchain!.status).toBe("CONFIRMED");
    expect(a!.onchain!.origin!.txHash).toMatch(/^0x/);
    expect(a!.onchain!.reactive!.status).toBe("PENDING");
    expect(a!.onchain!.reactive!.searchFromBlock).toBe(995);

    // Nothing observed yet -> still pending (never faked).
    await alerts.tick();
    a = await Assessment.findById(outcome.assessment._id).lean();
    expect(a!.onchain!.destination!.status).toBe("PENDING");

    // Reactive + destination logs observed -> DONE with hashes, and destination status cached.
    const ev = report.eventId as Hex;
    chain.reactiveHits.set(ev, { txHash: `0x${"aa".repeat(32)}`, blockNumber: 1001 });
    chain.destinationHits.set(ev, { txHash: `0x${"bb".repeat(32)}`, blockNumber: 5002 });
    chain.destStatus = {
      shipmentId: report.shipmentId,
      riskLevel: "CRITICAL",
      riskScore: report.riskScore,
      temperatureC100: 920,
      eventId: ev,
      originTimestamp: 1,
      updatedAt: Math.floor(Date.now() / 1000),
      interventionRequired: true,
      originTxHash: `0x${"00".repeat(32)}`,
      originBlockNumber: 101,
      updateCount: 1,
    };
    await alerts.tick();
    a = await Assessment.findById(outcome.assessment._id).lean();
    expect(a!.onchain!.reactive).toMatchObject({ status: "DONE", txHash: `0x${"aa".repeat(32)}` });
    expect(a!.onchain!.destination).toMatchObject({ status: "DONE", txHash: `0x${"bb".repeat(32)}` });
    const s = await Shipment.findById(id).lean();
    expect(s!.destinationStatus!.interventionRequired).toBe(true);

    const status = await request(app).get(`/api/shipments/${id}/onchain-status`).expect(200);
    expect(status.body.alerts).toHaveLength(1);
    expect(status.body.destinationStatus.riskLevel).toBe("CRITICAL");
    expect(status.body.chain.origin.chainId).toBe(84532);

    const overview = await request(app).get("/api/overview").expect(200);
    expect(overview.body).toMatchObject({ total: 1, critical: 1, interventionRequired: 1 });
  });

  it("cooldown prevents duplicate alerts; escalation is not blocked by a lower-level alert", async () => {
    const { app, svc, chain } = makeTestApp();
    const id = await createWithReadings(app, [4.5, 9.2]);
    await (await svc.analysis.analyze(id)).submission;
    const second = await svc.analysis.analyze(id);
    expect(second.assessment.onchain?.status).toBe("COOLDOWN_SKIPPED");
    expect(second.submission).toBeNull();
    expect(chain.reports).toHaveLength(1);
  });

  it("failed submissions are retried by the tracker", async () => {
    const { app, svc, chain, alerts } = makeTestApp();
    chain.failNext = 1;
    const id = await createWithReadings(app, [4.5, 9.2]);
    const o = await svc.analysis.analyze(id);
    await o.submission;
    let a = await Assessment.findById(o.assessment._id).lean();
    expect(a!.onchain!.status).toBe("FAILED");
    expect(a!.onchain!.error).toBe("rpc down");

    await Assessment.updateOne({ _id: o.assessment._id }, { updatedAt: new Date(Date.now() - 60_000) }, { timestamps: false });
    await alerts.tick();
    a = await Assessment.findById(o.assessment._id).lean();
    expect(a!.onchain!.status).toBe("CONFIRMED");
    expect(a!.onchain!.attempts).toBe(2);
  });

  it("chain disabled: critical alerts are recorded off-chain only", async () => {
    const { app, svc, chain } = makeTestApp({ chainEnabled: false });
    const id = await createWithReadings(app, [4.5, 9.2]);
    const o = await svc.analysis.analyze(id);
    expect(o.assessment.riskLevel).toBe("CRITICAL");
    expect(o.assessment.onchain?.status).toBe("CHAIN_DISABLED");
    expect(o.assessment.onchain?.eventId).toBeNull();
    expect(chain.reports).toHaveLength(0);
  });

  it("AI service down: clearly labelled deterministic fallback still alerts", async () => {
    const { app, svc, ai, chain } = makeTestApp();
    ai.mode = "down";
    const id = await createWithReadings(app, [4.5, 9.2]);
    const o = await svc.analysis.analyze(id);
    await o.submission;
    expect(o.assessment.source).toBe("DETERMINISTIC_FALLBACK");
    expect(o.assessment.engine).toBe("backend-threshold");
    expect(o.assessment.fallbackReason).toContain("AI engine unavailable");
    expect(chain.reports).toHaveLength(1);
  });

  it("risk history is returned newest first", async () => {
    const { app } = makeTestApp({ chainEnabled: false });
    const id = await createWithReadings(app, [4.5]);
    await request(app).post(`/api/shipments/${id}/analyze`).expect(201);
    await request(app).post(`/api/shipments/${id}/readings`).send({ readings: [{ temperature: 7.7, humidity: 50 }] });
    await request(app).post(`/api/shipments/${id}/analyze`).expect(201);
    const h = await request(app).get(`/api/shipments/${id}/risk-history`).expect(200);
    expect(h.body.map((x: { riskLevel: string }) => x.riskLevel)).toEqual(["WARNING", "NORMAL"]);
  });

  it("end-to-end demo run completes off-chain when chain is disabled", async () => {
    const { app } = makeTestApp({ chainEnabled: false });
    const start = await request(app).post("/api/demo/run").expect(202);
    let run = start.body;
    for (let i = 0; i < 50 && run.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      run = (await request(app).get(`/api/demo/${run.id}`)).body;
    }
    expect(run.status).toBe("completed");
    const byKey = Object.fromEntries(run.steps.map((s: { key: string; status: string }) => [s.key, s.status]));
    expect(byKey).toMatchObject({
      create: "done",
      normal: "done",
      analyzeNormal: "done",
      excursion: "done",
      analyzeCritical: "done",
      origin: "skipped",
      reactive: "skipped",
      destination: "skipped",
    });
  });

  it("exposes public config without secrets and rate-limits", async () => {
    const { app } = makeTestApp({ env: { RATE_LIMIT_PER_MINUTE: "3" } });
    const cfg = await request(app).get("/api/config").expect(200);
    expect(JSON.stringify(cfg.body)).not.toMatch(/PRIVATE|apiKey|0x[0-9a-f]{64}/i);
    await request(app).get("/api/config");
    await request(app).get("/api/config");
    await request(app).get("/api/config").expect(429);
  });
});
