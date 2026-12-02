import { z } from "zod";

const hexAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 20-byte address");
const optionalAddress = z.preprocess((v) => (v === "" ? undefined : v), hexAddress.optional());
const optionalUrl = z.preprocess((v) => (v === "" ? undefined : v), z.url().optional());
const optionalKey = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a 0x-prefixed 32-byte hex private key").optional(),
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/coldchain"),
  FRONTEND_ORIGIN: z.string().default("http://localhost:5173"),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(240),

  AI_ENGINE_URL: z.url().default("http://127.0.0.1:8001"),
  AI_ENGINE_TOKEN: z.string().optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

  // "disabled": off-chain only. "onchain": submit alerts to the origin chain configured below.
  CHAIN_MODE: z.enum(["disabled", "onchain"]).default("disabled"),
  ORIGIN_RPC_URL: optionalUrl,
  ORIGIN_CHAIN_ID: z.coerce.number().int().positive().default(84532),
  REPORTER_PRIVATE_KEY: optionalKey,
  SHIPMENT_MONITOR_ADDRESS: optionalAddress,

  REACTIVE_RPC_URL: optionalUrl,
  REACTIVE_CHAIN_ID: z.coerce.number().int().positive().default(5318007),
  COLDCHAIN_REACTIVE_ADDRESS: optionalAddress,

  DESTINATION_RPC_URL: optionalUrl,
  DESTINATION_CHAIN_ID: z.coerce.number().int().positive().default(1301),
  SHIPMENT_REGISTRY_ADDRESS: optionalAddress,

  ALERT_COOLDOWN_SECONDS: z.coerce.number().int().nonnegative().default(300),
  TRACKER_INTERVAL_MS: z.coerce.number().int().positive().default(8_000),
  CROSS_CHAIN_TIMEOUT_MINUTES: z.coerce.number().positive().default(30),
  TX_CONFIRMATION_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${msg}`);
  }
  const cfg = parsed.data;
  if (cfg.CHAIN_MODE === "onchain") {
    const missing = (["ORIGIN_RPC_URL", "REPORTER_PRIVATE_KEY", "SHIPMENT_MONITOR_ADDRESS"] as const).filter(
      (k) => !cfg[k],
    );
    if (missing.length) throw new Error(`CHAIN_MODE=onchain requires: ${missing.join(", ")}`);
  }
  return cfg;
}
