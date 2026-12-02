// Typed client for the ColdChain AI backend. The frontend never holds keys; it only calls the
// backend API and, for verification, reads public chain state with viem.

export type RiskLevel = "NORMAL" | "WARNING" | "CRITICAL";
export type SimMode = "normal" | "warning" | "critical" | "gradual" | "random";
export type CrossStatus = "NOT_APPLICABLE" | "NOT_CONFIGURED" | "PENDING" | "DONE" | "TIMEOUT";
export type OnchainStatus =
  | "NOT_REQUIRED"
  | "COOLDOWN_SKIPPED"
  | "CHAIN_DISABLED"
  | "QUEUED"
  | "SUBMITTED"
  | "CONFIRMED"
  | "FAILED";

export interface Shipment {
  _id: string;
  name: string;
  code: string;
  shipmentType: string;
  origin: string;
  destination: string;
  minTemp: number;
  maxTemp: number;
  minHumidity: number;
  maxHumidity: number;
  maxExcursionMinutes: number;
  alertThreshold: "WARNING" | "CRITICAL";
  currentRiskLevel: RiskLevel | "UNKNOWN";
  currentRiskScore: number | null;
  lastAssessmentAt: string | null;
  lastReading?: { temperature: number; humidity: number; timestamp: string };
  monitoring: { active: boolean; mode: SimMode; intervalSec: number };
  onchain: { shipmentIdBytes32: `0x${string}`; registered: boolean; registerTxHash: string | null };
  destinationStatus?: {
    riskLevel: RiskLevel | null;
    riskScore: number | null;
    interventionRequired: boolean;
    eventId: string | null;
    updatedAt: string | null;
  };
  createdAt: string;
  latestAssessment?: Assessment | null;
}

export interface Reading {
  _id: string;
  temperature: number;
  humidity: number;
  timestamp: string;
  sensorId: string;
  simulated: boolean;
  simulationMode: SimMode | null;
}

export interface Hop {
  status: CrossStatus;
  chainId?: number;
  txHash: string | null;
  blockNumber: number | null;
}

export interface Assessment {
  _id: string;
  riskLevel: RiskLevel;
  riskScore: number;
  reason: string;
  recommendedAction: string;
  requiresOnChainAlert: boolean;
  source: "AI" | "DETERMINISTIC_FALLBACK";
  engine: "ai-engine" | "backend-threshold";
  provider: string | null;
  model: string | null;
  fallbackReason: string | null;
  deterministic: { riskLevel: RiskLevel; riskScore: number; triggeredRules: string[] };
  aiProposal: { riskLevel: RiskLevel; riskScore: number } | null;
  guardrailsApplied: string[];
  groundingWarnings: string[];
  features: Record<string, unknown> | null;
  temperatureAtAssessment: number;
  readingCount: number;
  latencyMs: number | null;
  createdAt: string;
  onchain: {
    status: OnchainStatus;
    eventId: string | null;
    assessmentHash: string | null;
    attempts: number;
    error: string | null;
    origin?: Hop & { logIndex: number | null; confirmedAt?: string };
    reactive?: Hop;
    destination?: Hop;
  };
}

export interface ChainEndpoint {
  configured: boolean;
  chainId: number;
  name: string;
  explorer: string | null;
  contract: `0x${string}` | null;
  isLocal: boolean;
}

export interface ChainInfo {
  mode: "disabled" | "onchain";
  reporter: string | null;
  origin: ChainEndpoint;
  reactive: ChainEndpoint;
  destination: ChainEndpoint;
}

export interface DestinationStatus {
  riskLevel: RiskLevel;
  riskScore: number;
  temperatureC100: number;
  eventId: string;
  updatedAt: number;
  interventionRequired: boolean;
  updateCount: number;
}

export interface OnchainStatusResponse {
  chain: ChainInfo;
  shipmentIdBytes32: `0x${string}`;
  registered: boolean;
  registerTxHash: string | null;
  destinationStatus: DestinationStatus | null;
  destinationError: string | null;
  alerts: {
    assessmentId: string;
    createdAt: string;
    riskLevel: RiskLevel;
    riskScore: number;
    temperature: number;
    source: Assessment["source"];
    onchain: Assessment["onchain"];
  }[];
}

export interface Overview {
  total: number;
  normal: number;
  warning: number;
  critical: number;
  unknown: number;
  interventionRequired: number;
  monitoring: number;
}

export interface Health {
  status: string;
  mongo: string;
  chainMode: string;
  ai: { reachable: boolean; mode?: string; provider?: string; model?: string | null };
}

export interface DemoStep {
  key: string;
  title: string;
  status: "pending" | "running" | "done" | "failed" | "skipped" | "waiting";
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

export interface CreateShipmentBody {
  name: string;
  shipmentType: string;
  origin?: string;
  destination?: string;
  minTemp: number;
  maxTemp: number;
  minHumidity?: number;
  maxHumidity?: number;
  maxExcursionMinutes?: number;
  alertThreshold?: "WARNING" | "CRITICAL";
}

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "/api";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const details = body?.details;
    const msg =
      Array.isArray(details) && details[0]?.message
        ? `${details[0].path ? `${details[0].path}: ` : ""}${details[0].message}`
        : (body?.error ?? `HTTP ${res.status}`);
    throw new ApiError(res.status, msg, details);
  }
  return body as T;
}

const post = <T>(path: string, body?: unknown) => req<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) });

export const api = {
  health: () => req<Health>("/health"),
  config: () => req<{ chain: ChainInfo }>("/config"),
  overview: () => req<Overview>("/overview"),
  shipments: () => req<Shipment[]>("/shipments"),
  shipment: (id: string) => req<Shipment>(`/shipments/${id}`),
  createShipment: (b: CreateShipmentBody) => post<Shipment>("/shipments", b),
  readings: (id: string, limit = 120) => req<Reading[]>(`/shipments/${id}/readings?limit=${limit}`),
  riskHistory: (id: string, limit = 50) => req<Assessment[]>(`/shipments/${id}/risk-history?limit=${limit}`),
  onchainStatus: (id: string) => req<OnchainStatusResponse>(`/shipments/${id}/onchain-status`),
  analyze: (id: string) => post<Assessment>(`/shipments/${id}/analyze`),
  simulate: (id: string, b: { mode: SimMode; count?: number; temperature?: number; analyze?: boolean; spacingSec?: number }) =>
    post<{ readings: Reading[]; assessment: Assessment | null }>(`/shipments/${id}/simulate`, b),
  startMonitoring: (id: string, mode: SimMode, intervalSec: number) =>
    post(`/shipments/${id}/monitoring/start`, { mode, intervalSec }),
  setMonitoringMode: (id: string, mode: SimMode) => post(`/shipments/${id}/monitoring/mode`, { mode }),
  stopMonitoring: (id: string) => post(`/shipments/${id}/monitoring/stop`),
  runDemo: () => post<DemoRun>("/demo/run"),
  demo: (runId: string) => req<DemoRun>(`/demo/${runId}`),
  latestDemo: () => req<DemoRun | null>("/demo/latest"),
};
