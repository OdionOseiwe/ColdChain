import { buildServices, createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { connectDb, disconnectDb } from "./db.js";
import { logger } from "./logger.js";
import { Shipment } from "./models/index.js";
import { HttpAiClient } from "./services/aiClient.js";
import { AlertService } from "./services/alerts.js";
import { createChainService } from "./services/chain.js";

async function main() {
  const cfg = loadConfig();
  await connectDb(cfg.MONGODB_URI);
  // Monitoring loops are in-memory; clear stale flags from a previous process.
  await Shipment.updateMany({ "monitoring.active": true }, { "monitoring.active": false });

  const chain = createChainService(cfg);
  const alerts = new AlertService(chain, {
    intervalMs: cfg.TRACKER_INTERVAL_MS,
    crossChainTimeoutMinutes: cfg.CROSS_CHAIN_TIMEOUT_MINUTES,
    txConfirmationTimeoutMs: cfg.TX_CONFIRMATION_TIMEOUT_MS,
  });
  const ai = new HttpAiClient(cfg.AI_ENGINE_URL, cfg.AI_ENGINE_TOKEN, cfg.AI_TIMEOUT_MS);
  const svc = buildServices(cfg, ai, chain, alerts);
  alerts.start();

  const server = createApp(svc).listen(cfg.PORT, () => {
    const info = chain.info();
    logger.info(
      {
        port: cfg.PORT,
        chainMode: cfg.CHAIN_MODE,
        origin: `${info.origin.name} ${info.origin.contract ?? "-"}`,
        reactive: info.reactive.configured ? `${info.reactive.name} ${info.reactive.contract}` : "not configured",
        destination: info.destination.configured
          ? `${info.destination.name} ${info.destination.contract}`
          : "not configured",
      },
      "ColdChain AI backend listening",
    );
  });

  const shutdown = async () => {
    logger.info("shutting down");
    svc.monitor.stopAll();
    alerts.stop();
    server.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logger.fatal({ err: err instanceof Error ? err.message : String(err) }, "startup failed");
  process.exit(1);
});
