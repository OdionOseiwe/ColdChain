import mongoose, { Schema, type InferSchemaType, type HydratedDocument } from "mongoose";

export const RISK_LEVELS = ["NORMAL", "WARNING", "CRITICAL"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const LEVEL_RANK: Record<RiskLevel, number> = { NORMAL: 0, WARNING: 1, CRITICAL: 2 };

export const SHIPMENT_TYPES = [
  "VACCINE",
  "PHARMACEUTICAL",
  "FOOD",
  "AGRICULTURE",
  "LAB_SAMPLE",
  "MEDICAL_SUPPLY",
  "OTHER",
] as const;

export const SIM_MODES = ["normal", "warning", "critical", "gradual", "random"] as const;
export type SimMode = (typeof SIM_MODES)[number];

// ------------------------------------------------------------------ Shipment (off-chain metadata)

const shipmentSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },
    code: { type: String, required: true, unique: true, index: true },
    shipmentType: { type: String, enum: SHIPMENT_TYPES, default: "OTHER" },
    origin: { type: String, default: "", maxlength: 120 },
    destination: { type: String, default: "", maxlength: 120 },
    // Configurable per shipment. These are operator inputs, never AI outputs.
    minTemp: { type: Number, required: true },
    maxTemp: { type: Number, required: true },
    minHumidity: { type: Number, default: 20 },
    maxHumidity: { type: Number, default: 80 },
    maxExcursionMinutes: { type: Number, default: 30 },
    alertThreshold: { type: String, enum: ["WARNING", "CRITICAL"], default: "CRITICAL" },

    currentRiskLevel: { type: String, enum: [...RISK_LEVELS, "UNKNOWN"], default: "UNKNOWN" },
    currentRiskScore: { type: Number, default: null },
    lastAssessmentAt: { type: Date, default: null },
    lastReading: {
      temperature: Number,
      humidity: Number,
      timestamp: Date,
    },
    monitoring: {
      active: { type: Boolean, default: false },
      mode: { type: String, enum: SIM_MODES, default: "normal" },
      intervalSec: { type: Number, default: 5 },
    },
    onchain: {
      shipmentIdBytes32: { type: String, required: true },
      registered: { type: Boolean, default: false },
      registerTxHash: { type: String, default: null },
    },
    // Cached read of ShipmentRegistry on the destination chain (source of truth is the chain).
    destinationStatus: {
      riskLevel: { type: String, default: null },
      riskScore: { type: Number, default: null },
      interventionRequired: { type: Boolean, default: false },
      eventId: { type: String, default: null },
      updatedAt: { type: Date, default: null },
    },
  },
  { timestamps: true },
);

// ------------------------------------------------------------------ Reading (sensor history)

const readingSchema = new Schema(
  {
    shipment: { type: Schema.Types.ObjectId, ref: "Shipment", required: true, index: true },
    temperature: { type: Number, required: true, min: -100, max: 100 },
    humidity: { type: Number, required: true, min: 0, max: 100 },
    timestamp: { type: Date, required: true, index: true },
    sensorId: { type: String, required: true },
    simulated: { type: Boolean, required: true },
    simulationMode: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
readingSchema.index({ shipment: 1, timestamp: -1 });

// ------------------------------------------------------------------ Assessment (+ on-chain evidence)

export const ONCHAIN_STATUSES = [
  "NOT_REQUIRED", // below the alert threshold
  "COOLDOWN_SKIPPED", // an equivalent alert was already submitted recently
  "CHAIN_DISABLED", // CHAIN_MODE=disabled: recorded off-chain only
  "QUEUED",
  "SUBMITTED",
  "CONFIRMED", // ShipmentRiskDetected emitted on origin chain
  "FAILED",
] as const;
export const CROSS_STATUSES = ["NOT_APPLICABLE", "NOT_CONFIGURED", "PENDING", "DONE", "TIMEOUT"] as const;

const assessmentSchema = new Schema(
  {
    shipment: { type: Schema.Types.ObjectId, ref: "Shipment", required: true, index: true },
    riskLevel: { type: String, enum: RISK_LEVELS, required: true },
    riskScore: { type: Number, required: true, min: 0, max: 100 },
    reason: { type: String, required: true },
    recommendedAction: { type: String, required: true },
    requiresOnChainAlert: { type: Boolean, required: true },
    // "AI" = LLM assessment (validated + guardrailed). Fallbacks are deterministic rules.
    source: { type: String, enum: ["AI", "DETERMINISTIC_FALLBACK"], required: true },
    engine: { type: String, enum: ["ai-engine", "backend-threshold"], required: true },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    fallbackReason: { type: String, default: null },
    deterministic: {
      riskLevel: { type: String, enum: RISK_LEVELS },
      riskScore: Number,
      triggeredRules: [String],
    },
    aiProposal: { type: Schema.Types.Mixed, default: null },
    guardrailsApplied: { type: [String], default: [] },
    groundingWarnings: { type: [String], default: [] },
    features: { type: Schema.Types.Mixed, default: null },
    temperatureAtAssessment: { type: Number, required: true },
    readingCount: { type: Number, required: true },
    latencyMs: { type: Number, default: null },

    onchain: {
      status: { type: String, enum: ONCHAIN_STATUSES, required: true },
      eventId: { type: String, default: null },
      assessmentHash: { type: String, default: null },
      attempts: { type: Number, default: 0 },
      error: { type: String, default: null },
      origin: {
        chainId: Number,
        txHash: { type: String, default: null },
        blockNumber: { type: Number, default: null },
        logIndex: { type: Number, default: null },
        submittedAt: Date,
        confirmedAt: Date,
      },
      reactive: {
        status: { type: String, enum: CROSS_STATUSES, default: "NOT_APPLICABLE" },
        chainId: Number,
        txHash: { type: String, default: null },
        blockNumber: { type: Number, default: null },
        searchFromBlock: { type: Number, default: null },
        seenAt: Date,
      },
      destination: {
        status: { type: String, enum: CROSS_STATUSES, default: "NOT_APPLICABLE" },
        chainId: Number,
        txHash: { type: String, default: null },
        blockNumber: { type: Number, default: null },
        searchFromBlock: { type: Number, default: null },
        deliveredAt: Date,
      },
    },
  },
  { timestamps: true },
);
assessmentSchema.index({ shipment: 1, createdAt: -1 });
assessmentSchema.index(
  { "onchain.eventId": 1 },
  { unique: true, partialFilterExpression: { "onchain.eventId": { $type: "string" } } },
);
assessmentSchema.index({ "onchain.status": 1 });

export type ShipmentDoc = HydratedDocument<InferSchemaType<typeof shipmentSchema>>;
export type ReadingDoc = HydratedDocument<InferSchemaType<typeof readingSchema>>;
export type AssessmentDoc = HydratedDocument<InferSchemaType<typeof assessmentSchema>>;

export const Shipment = mongoose.model("Shipment", shipmentSchema);
export const Reading = mongoose.model("Reading", readingSchema);
export const Assessment = mongoose.model("Assessment", assessmentSchema);
