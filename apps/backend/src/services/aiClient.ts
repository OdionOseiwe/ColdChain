import { z } from "zod";
import { LEVEL_RANK, RISK_LEVELS, type RiskLevel } from "../models/index.js";
import { logger } from "../logger.js";

export interface AssessInput {
  shipment: {
    shipmentId: string;
    name: string;
    shipmentType: string;
    minTemp: number;
    maxTemp: number;
    minHumidity: number;
    maxHumidity: number;
    maxExcursionMinutes: number;
  };
  readings: { temperature: number; humidity: number; timestamp: string; sensorId: string }[];
  previousAssessments: { riskLevel: RiskLevel; riskScore: number; timestamp: string; source: string }[];
  alertThreshold: "WARNING" | "CRITICAL";
}

const riskAssessmentSchema = z.strictObject({
  riskLevel: z.enum(RISK_LEVELS),
  riskScore: z.number().int().min(0).max(100),
  reason: z.string().min(1).max(1500),
  recommendedAction: z.string().min(1).max(800),
  requiresOnChainAlert: z.boolean(),
});

/** Schema for the AI engine HTTP response. Re-validated here: the backend trusts nothing it receives. */
export const engineResponseSchema = z.object({
  shipmentId: z.string(),
  assessment: riskAssessmentSchema,
  source: z.enum(["AI", "DETERMINISTIC_FALLBACK"]),
  provider: z.string(),
  model: z.string().nullable(),
  deterministic: z.object({
    riskLevel: z.enum(RISK_LEVELS),
    riskScore: z.number().int().min(0).max(100),
    triggeredRules: z.array(z.string()),
    summary: z.string(),
  }),
  aiProposal: riskAssessmentSchema.nullable(),
  guardrailsApplied: z.array(z.string()),
  groundingWarnings: z.array(z.string()),
  fallbackReason: z.string().nullable(),
  features: z.record(z.string(), z.unknown()),
  alertThreshold: z.string(),
  latencyMs: z.number(),
  assessedAt: z.string(),
  disclaimer: z.string(),
});

export type EngineResponse = z.infer<typeof engineResponseSchema>;

export interface AssessmentResult extends EngineResponse {
  engine: "ai-engine" | "backend-threshold";
}

export interface AiClient {
  assess(input: AssessInput): Promise<AssessmentResult>;
  health(): Promise<{ reachable: boolean; mode?: string; provider?: string; model?: string | null }>;
}

export class HttpAiClient implements AiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
    private readonly timeoutMs: number,
  ) {}

  async assess(input: AssessInput): Promise<AssessmentResult> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/assess`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.token ? { "x-internal-token": this.token } : {}),
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) throw new Error(`AI engine HTTP ${res.status}`);
      const parsed = engineResponseSchema.safeParse(await res.json());
      if (!parsed.success) throw new Error(`AI engine response failed validation: ${parsed.error.issues[0]?.message}`);
      return { ...parsed.data, engine: "ai-engine" };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.warn({ reason }, "AI engine unavailable; using backend threshold fallback");
      return thresholdFallback(input, `AI engine unavailable: ${reason}`);
    }
  }

  async health() {
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3_000) });
      if (!res.ok) return { reachable: false };
      const j = (await res.json()) as { mode?: string; provider?: string; model?: string | null };
      return { reachable: true, mode: j.mode, provider: j.provider, model: j.model };
    } catch {
      return { reachable: false };
    }
  }
}

/**
 * Last-resort deterministic check used only when the AI engine service itself cannot be reached.
 * Pure limit comparison; clearly labelled so it is never mistaken for an AI assessment.
 */
export function thresholdFallback(input: AssessInput, reason: string): AssessmentResult {
  const s = input.shipment;
  const cur = input.readings.at(-1)!;
  const t = cur.temperature;
  const margin = Math.max(0.5, Math.round((s.maxTemp - s.minTemp) * 10) / 100);
  let level: RiskLevel = "NORMAL";
  const rules: string[] = [];
  if (t > s.maxTemp || t < s.minTemp) {
    level = "CRITICAL";
    rules.push(`TEMP_OUT_OF_RANGE: ${t}°C outside ${s.minTemp}-${s.maxTemp}°C`);
  } else if (s.maxTemp - t <= margin || t - s.minTemp <= margin) {
    level = "WARNING";
    rules.push(`NEAR_LIMIT: ${t}°C within ${margin}°C of a limit`);
  }
  if (cur.humidity < s.minHumidity || cur.humidity > s.maxHumidity) {
    rules.push(`HUMIDITY_OUT_OF_RANGE: ${cur.humidity}%`);
    if (level === "NORMAL") level = "WARNING";
  }
  const score = level === "CRITICAL" ? 75 : level === "WARNING" ? 50 : 15;
  const summary = rules.length ? rules.join("; ") : `${t}°C within ${s.minTemp}-${s.maxTemp}°C`;
  const actions: Record<RiskLevel, string> = {
    CRITICAL: "Escalate to the logistics/QA operator and quarantine pending quality review.",
    WARNING: "Increase monitoring and inspect the refrigeration unit.",
    NORMAL: "Continue routine monitoring.",
  };
  return {
    engine: "backend-threshold",
    shipmentId: s.shipmentId,
    assessment: {
      riskLevel: level,
      riskScore: score,
      reason: `[Deterministic threshold rules — AI service offline] ${summary}`,
      recommendedAction: actions[level],
      requiresOnChainAlert: LEVEL_RANK[level] >= LEVEL_RANK[input.alertThreshold],
    },
    source: "DETERMINISTIC_FALLBACK",
    provider: "none",
    model: null,
    deterministic: { riskLevel: level, riskScore: score, triggeredRules: rules, summary },
    aiProposal: null,
    guardrailsApplied: [],
    groundingWarnings: [],
    fallbackReason: reason,
    features: { currentTemp: t, currentHumidity: cur.humidity, readingCount: input.readings.length },
    alertThreshold: input.alertThreshold,
    latencyMs: 0,
    assessedAt: new Date().toISOString(),
    disclaimer: "Not a certified medical or regulatory safety system.",
  };
}
