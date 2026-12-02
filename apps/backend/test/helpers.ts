import mongoose from "mongoose";
import type { Hex } from "viem";
import { buildServices, createApp, type AppServices } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { thresholdFallback, type AiClient, type AssessInput, type AssessmentResult } from "../src/services/aiClient.js";
import { AlertService } from "../src/services/alerts.js";
import type {
  ChainInfo,
  ChainService,
  CrossChainHit,
  DestinationStatus,
  OriginEvent,
  ReportRiskParams,
} from "../src/services/chain.js";

export const MONGO_TEST_URI = process.env.MONGODB_TEST_URI ?? "mongodb://127.0.0.1:27017/coldchain_test";

export async function connectTestDb() {
  if (mongoose.connection.readyState !== 1) await mongoose.connect(MONGO_TEST_URI);
  await mongoose.connection.db!.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
}

/** Test double for the AI service: echoes deterministic thresholds but labels itself as AI. */
export class FakeAi implements AiClient {
  calls: AssessInput[] = [];
  mode: "ai" | "down" = "ai";
  async assess(input: AssessInput): Promise<AssessmentResult> {
    this.calls.push(input);
    const base = thresholdFallback(input, "unused");
    if (this.mode === "down") return thresholdFallback(input, "AI engine unavailable: test");
    return {
      ...base,
      engine: "ai-engine",
      source: "AI",
      provider: "fake",
      model: "fake-model",
      fallbackReason: null,
      assessment: { ...base.assessment, reason: `AI: ${base.deterministic.summary}` },
    };
  }
  async health() {
    return { reachable: true, mode: "AI", provider: "fake", model: "fake-model" };
  }
}

/** In-memory ChainService used by API tests. It records calls; it does NOT touch any network. */
export class FakeChain implements ChainService {
  enabled = true;
  registered = new Set<string>();
  reports: ReportRiskParams[] = [];
  failNext = 0;
  reactiveHits = new Map<string, CrossChainHit>();
  destinationHits = new Map<string, CrossChainHit>();
  destStatus: DestinationStatus | null = null;
  private block = 100;

  info(): ChainInfo {
    const ep = (chainId: number, name: string, configured = true) => ({
      configured,
      chainId,
      name,
      explorer: "https://example.invalid",
      contract: "0x00000000000000000000000000000000000000aa" as const,
      isLocal: false,
    });
    return {
      mode: this.enabled ? "onchain" : "disabled",
      reporter: "0x00000000000000000000000000000000000000bb",
      origin: ep(84532, "Base Sepolia"),
      reactive: ep(5318007, "Reactive Lasna"),
      destination: ep(1301, "Unichain Sepolia"),
    };
  }
  async ensureRegistered(id: Hex) {
    if (this.registered.has(id)) return { txHash: null };
    this.registered.add(id);
    return { txHash: `0x${"11".repeat(32)}` as Hex };
  }
  async reportRisk(p: ReportRiskParams): Promise<OriginEvent> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("rpc down");
    }
    if (this.reports.some((r) => r.eventId === p.eventId)) throw new Error("contract reverted: EventAlreadyProcessed");
    this.reports.push(p);
    return { txHash: `0x${String(this.reports.length).padStart(64, "0")}` as Hex, blockNumber: ++this.block, logIndex: 0 };
  }
  async findOriginEvent() {
    return null;
  }
  async isEventProcessed(eventId: Hex) {
    return this.reports.some((r) => r.eventId === eventId);
  }
  async crossChainBlockHeights() {
    return { reactive: 1000, destination: 5000 };
  }
  async findReactiveForward(eventId: Hex) {
    return this.reactiveHits.get(eventId) ?? null;
  }
  async findDestinationUpdate(eventId: Hex) {
    return this.destinationHits.get(eventId) ?? null;
  }
  async readDestinationStatus() {
    return this.destStatus;
  }
}

export function makeTestApp(opts: { chainEnabled?: boolean; env?: Record<string, string> } = {}) {
  const cfg = loadConfig({
    NODE_ENV: "test",
    MONGODB_URI: MONGO_TEST_URI,
    ALERT_COOLDOWN_SECONDS: "300",
    RATE_LIMIT_PER_MINUTE: "10000",
    ...opts.env,
  } as NodeJS.ProcessEnv);
  const ai = new FakeAi();
  const chain = new FakeChain();
  chain.enabled = opts.chainEnabled ?? true;
  const alerts = new AlertService(chain, { intervalMs: 1000, crossChainTimeoutMinutes: 30, txConfirmationTimeoutMs: 5000 });
  const svc: AppServices = buildServices(cfg, ai, chain, alerts);
  return { app: createApp(svc), svc, ai, chain, alerts };
}

export const vaccineShipment = {
  name: "Vaccine Shipment 001",
  shipmentType: "VACCINE",
  minTemp: 2,
  maxTemp: 8,
};
