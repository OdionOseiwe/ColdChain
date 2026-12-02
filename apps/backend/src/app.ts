import cors from "cors";
import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import mongoose from "mongoose";
import { pinoHttp } from "pino-http";
import type { Config } from "./config.js";
import { errorHandler, HttpError, notFound } from "./lib/errors.js";
import { logger } from "./logger.js";
import { Shipment } from "./models/index.js";
import { shipmentsRouter } from "./routes/shipments.js";
import type { AiClient } from "./services/aiClient.js";
import type { AlertService } from "./services/alerts.js";
import { AnalysisService } from "./services/analysis.js";
import type { ChainService } from "./services/chain.js";
import { DemoService } from "./services/demo.js";
import { MonitorService } from "./services/monitor.js";

export interface AppServices {
  cfg: Config;
  ai: AiClient;
  chain: ChainService;
  alerts: AlertService;
  analysis: AnalysisService;
  monitor: MonitorService;
  demo: DemoService;
}

export function buildServices(cfg: Config, ai: AiClient, chain: ChainService, alerts: AlertService): AppServices {
  const analysis = new AnalysisService({ ai, chain, alerts, alertCooldownSeconds: cfg.ALERT_COOLDOWN_SECONDS });
  return {
    cfg,
    ai,
    chain,
    alerts,
    analysis,
    monitor: new MonitorService(analysis),
    demo: new DemoService(analysis, chain),
  };
}

export function createApp(svc: AppServices) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: svc.cfg.FRONTEND_ORIGIN.split(",").map((s) => s.trim()) }));
  app.use(express.json({ limit: "200kb" }));
  if (svc.cfg.NODE_ENV !== "test") app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.method === "GET" } }));

  const api = Router();
  api.use(
    rateLimit({
      windowMs: 60_000,
      limit: svc.cfg.RATE_LIMIT_PER_MINUTE,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "rate_limited" },
    }),
  );

  api.get("/health", async (_req, res) => {
    res.json({
      status: "ok",
      mongo: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
      ai: await svc.ai.health(),
      chainMode: svc.cfg.CHAIN_MODE,
    });
  });

  /** Public, secret-free configuration for the dashboard (addresses, chain ids, explorers). */
  api.get("/config", (_req, res) => {
    res.json({ chain: svc.chain.info() });
  });

  api.get("/overview", async (_req, res) => {
    const [total, byLevel, intervention, monitoring] = await Promise.all([
      Shipment.countDocuments(),
      Shipment.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$currentRiskLevel", n: { $sum: 1 } } }]),
      Shipment.countDocuments({
        $or: [{ "destinationStatus.interventionRequired": true }, { currentRiskLevel: "CRITICAL" }],
      }),
      Shipment.countDocuments({ "monitoring.active": true }),
    ]);
    const count = (l: string) => byLevel.find((b) => b._id === l)?.n ?? 0;
    res.json({
      total,
      normal: count("NORMAL"),
      warning: count("WARNING"),
      critical: count("CRITICAL"),
      unknown: count("UNKNOWN"),
      interventionRequired: intervention,
      monitoring,
    });
  });

  api.use("/shipments", shipmentsRouter(svc));

  api.post("/demo/run", (_req, res) => {
    res.status(202).json(svc.demo.start());
  });
  api.get("/demo/latest", (_req, res) => {
    res.json(svc.demo.latest());
  });
  api.get("/demo/:runId", (req, res) => {
    const run = svc.demo.get(req.params.runId);
    if (!run) throw new HttpError(404, "demo run not found");
    res.json(run);
  });

  app.use("/api", api);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
