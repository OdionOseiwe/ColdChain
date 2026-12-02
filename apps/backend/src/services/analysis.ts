import mongoose from "mongoose";
import { keccak256, stringToHex } from "viem";
import { HttpError } from "../lib/errors.js";
import { logger } from "../logger.js";
import {
  Assessment,
  LEVEL_RANK,
  Reading,
  Shipment,
  type AssessmentDoc,
  type RiskLevel,
  type ShipmentDoc,
} from "../models/index.js";
import type { AiClient, AssessmentResult } from "./aiClient.js";
import { eventIdFor, type ChainService } from "./chain.js";

const HISTORY_READINGS = 100;
const HISTORY_ASSESSMENTS = 10;

export interface AlertQueue {
  submit(assessmentId: string): Promise<void>;
}

export interface AnalysisDeps {
  ai: AiClient;
  chain: ChainService;
  alerts: AlertQueue;
  alertCooldownSeconds: number;
}

export interface AnalyzeOutcome {
  assessment: AssessmentDoc;
  /** Resolves when the background on-chain submission finishes (if one was queued). */
  submission: Promise<void> | null;
}

export class AnalysisService {
  constructor(private readonly deps: AnalysisDeps) {}

  async analyze(shipmentId: string): Promise<AnalyzeOutcome> {
    const shipment = (await Shipment.findById(shipmentId)) as ShipmentDoc | null;
    if (!shipment) throw new HttpError(404, "shipment not found");

    const readings = (
      await Reading.find({ shipment: shipment._id }).sort({ timestamp: -1 }).limit(HISTORY_READINGS).lean()
    ).reverse();
    if (readings.length === 0) throw new HttpError(409, "shipment has no sensor readings to analyse");

    const previous = await Assessment.find({ shipment: shipment._id })
      .sort({ createdAt: -1 })
      .limit(HISTORY_ASSESSMENTS)
      .lean();

    const alertThreshold = (shipment.alertThreshold ?? "CRITICAL") as "WARNING" | "CRITICAL";
    const result = await this.deps.ai.assess({
      shipment: {
        shipmentId: shipment.code,
        name: shipment.name,
        shipmentType: shipment.shipmentType ?? "OTHER",
        minTemp: shipment.minTemp,
        maxTemp: shipment.maxTemp,
        minHumidity: shipment.minHumidity ?? 0,
        maxHumidity: shipment.maxHumidity ?? 100,
        maxExcursionMinutes: shipment.maxExcursionMinutes ?? 30,
      },
      readings: readings.map((r) => ({
        temperature: r.temperature,
        humidity: r.humidity,
        timestamp: r.timestamp.toISOString(),
        sensorId: r.sensorId,
      })),
      previousAssessments: previous.reverse().map((a) => ({
        riskLevel: a.riskLevel as RiskLevel,
        riskScore: a.riskScore,
        timestamp: a.createdAt.toISOString(),
        source: a.source,
      })),
      alertThreshold,
    });

    const current = readings.at(-1)!;
    const final = applyBackendSafetyFloor(result, current.temperature, shipment);
    const requiresAlert = LEVEL_RANK[final.assessment.riskLevel] >= LEVEL_RANK[alertThreshold];

    const _id = new mongoose.Types.ObjectId();
    const eventId = eventIdFor(_id.toHexString());
    const assessmentHash = keccak256(
      stringToHex(
        JSON.stringify({
          shipment: shipment.code,
          assessment: final.assessment,
          source: final.source,
          model: final.model,
          deterministic: final.deterministic,
          assessedAt: final.assessedAt,
        }),
      ),
    );

    let status: "NOT_REQUIRED" | "CHAIN_DISABLED" | "COOLDOWN_SKIPPED" | "QUEUED" = "NOT_REQUIRED";
    if (requiresAlert) {
      if (!this.deps.chain.enabled) status = "CHAIN_DISABLED";
      else if (await this.inCooldown(shipment, final.assessment.riskLevel)) status = "COOLDOWN_SKIPPED";
      else status = "QUEUED";
    }

    const doc = await Assessment.create({
      _id,
      shipment: shipment._id,
      ...final.assessment,
      requiresOnChainAlert: requiresAlert,
      source: final.source,
      engine: final.engine,
      provider: final.provider,
      model: final.model,
      fallbackReason: final.fallbackReason,
      deterministic: {
        riskLevel: final.deterministic.riskLevel,
        riskScore: final.deterministic.riskScore,
        triggeredRules: final.deterministic.triggeredRules,
      },
      aiProposal: final.aiProposal,
      guardrailsApplied: final.guardrailsApplied,
      groundingWarnings: final.groundingWarnings,
      features: final.features,
      temperatureAtAssessment: current.temperature,
      readingCount: readings.length,
      latencyMs: final.latencyMs,
      onchain: {
        status,
        eventId: status === "QUEUED" ? eventId : null,
        assessmentHash: requiresAlert ? assessmentHash : null,
      },
    });

    await Shipment.updateOne(
      { _id: shipment._id },
      {
        currentRiskLevel: final.assessment.riskLevel,
        currentRiskScore: final.assessment.riskScore,
        lastAssessmentAt: doc.createdAt,
      },
    );

    logger.info(
      { shipment: shipment.code, level: doc.riskLevel, source: doc.source, onchain: status },
      "assessment recorded",
    );

    const submission =
      status === "QUEUED"
        ? this.deps.alerts.submit(doc._id.toHexString()).catch((err) => {
            logger.error({ err: String(err) }, "alert submission crashed");
          })
        : null;
    return { assessment: doc as AssessmentDoc, submission };
  }

  /** Skip a new on-chain alert if one of the same or higher level was sent recently. */
  private async inCooldown(shipment: ShipmentDoc, level: RiskLevel): Promise<boolean> {
    if (this.deps.alertCooldownSeconds <= 0) return false;
    const since = new Date(Date.now() - this.deps.alertCooldownSeconds * 1000);
    const levels = (Object.keys(LEVEL_RANK) as RiskLevel[]).filter((l) => LEVEL_RANK[l] >= LEVEL_RANK[level]);
    const recent = await Assessment.exists({
      shipment: shipment._id,
      createdAt: { $gte: since },
      riskLevel: { $in: levels },
      "onchain.status": { $in: ["QUEUED", "SUBMITTED", "CONFIRMED"] },
    });
    return recent !== null;
  }
}

/** Belt-and-braces: whatever the engine says, an out-of-limit reading is never below CRITICAL. */
export function applyBackendSafetyFloor(
  result: AssessmentResult,
  currentTemp: number,
  s: { minTemp: number; maxTemp: number },
): AssessmentResult {
  const outOfRange = currentTemp > s.maxTemp || currentTemp < s.minTemp;
  if (!outOfRange || result.assessment.riskLevel === "CRITICAL") return result;
  return {
    ...result,
    assessment: {
      ...result.assessment,
      riskLevel: "CRITICAL",
      riskScore: Math.max(70, result.assessment.riskScore),
      reason: `${result.assessment.reason} [Backend guardrail: ${currentTemp}°C is outside ${s.minTemp}-${s.maxTemp}°C.]`,
    },
    guardrailsApplied: [...result.guardrailsApplied, "BACKEND_SAFETY_FLOOR: out-of-range reading forced CRITICAL"],
  };
}
