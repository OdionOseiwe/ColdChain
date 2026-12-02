import { Router } from "express";
import type { Hex } from "viem";
import { HttpError } from "../lib/errors.js";
import { Assessment, Reading, Shipment, type ShipmentDoc } from "../models/index.js";
import type { AppServices } from "../app.js";
import { describeChainError } from "../services/chain.js";
import { addReadings, generateSimulated } from "../services/readings.js";
import { createShipment } from "../services/shipments.js";
import {
  createShipmentSchema,
  listQuery,
  modeSchema,
  monitoringSchema,
  objectIdParam,
  postReadingsSchema,
  simulateSchema,
} from "./schemas.js";

async function loadShipment(id: unknown): Promise<ShipmentDoc> {
  const { id: sid } = objectIdParam.parse({ id });
  const s = (await Shipment.findById(sid)) as ShipmentDoc | null;
  if (!s) throw new HttpError(404, "shipment not found");
  return s;
}

export function shipmentsRouter(svc: AppServices): Router {
  const r = Router();

  r.post("/", async (req, res) => {
    const input = createShipmentSchema.parse(req.body);
    const s = await createShipment(input, svc.chain);
    res.status(201).json(s);
  });

  r.get("/", async (_req, res) => {
    const list = await Shipment.find().sort({ createdAt: -1 }).limit(200).lean();
    res.json(list.map((s) => ({ ...s, monitoring: { ...s.monitoring, active: svc.monitor.isActive(String(s._id)) } })));
  });

  r.get("/:id", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const latest = await Assessment.findOne({ shipment: s._id }).sort({ createdAt: -1 }).lean();
    res.json({ ...s.toObject(), monitoring: { ...s.monitoring, active: svc.monitor.isActive(s.id) }, latestAssessment: latest });
  });

  // ---- sensor readings

  r.post("/:id/readings", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const body = postReadingsSchema.parse(req.body);
    const saved = await addReadings(s, body.readings, { simulated: false });
    const assessment = body.analyze ? (await svc.analysis.analyze(s.id)).assessment : null;
    res.status(201).json({ readings: saved, assessment });
  });

  r.get("/:id/readings", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const { limit } = listQuery.parse(req.query);
    const rows = await Reading.find({ shipment: s._id }).sort({ timestamp: -1 }).limit(limit).lean();
    res.json(rows.reverse());
  });

  r.post("/:id/simulate", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const body = simulateSchema.parse(req.body);
    const inputs = generateSimulated(s, body.count, body);
    const saved = await addReadings(s, inputs, { simulated: true, mode: body.mode });
    const assessment = body.analyze ? (await svc.analysis.analyze(s.id)).assessment : null;
    res.status(201).json({ readings: saved, assessment });
  });

  // ---- analysis

  r.post("/:id/analyze", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const { assessment } = await svc.analysis.analyze(s.id);
    res.status(201).json(assessment);
  });

  r.get("/:id/risk-history", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const { limit } = listQuery.parse(req.query);
    const rows = await Assessment.find({ shipment: s._id }).sort({ createdAt: -1 }).limit(limit).lean();
    res.json(rows);
  });

  r.get("/:id/onchain-status", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const alerts = await Assessment.find({ shipment: s._id, "onchain.eventId": { $ne: null } })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    let destination: unknown = null;
    let destinationError: string | null = null;
    if (svc.chain.enabled && svc.chain.info().destination.configured) {
      try {
        destination = await svc.alerts.refreshDestinationStatus(s.id);
      } catch (err) {
        destinationError = describeChainError(err);
      }
    }
    res.json({
      chain: svc.chain.info(),
      shipmentIdBytes32: s.onchain?.shipmentIdBytes32 as Hex,
      registered: s.onchain?.registered ?? false,
      registerTxHash: s.onchain?.registerTxHash ?? null,
      destinationStatus: destination,
      destinationError,
      alerts: alerts.map((a) => ({
        assessmentId: a._id,
        createdAt: a.createdAt,
        riskLevel: a.riskLevel,
        riskScore: a.riskScore,
        temperature: a.temperatureAtAssessment,
        source: a.source,
        onchain: a.onchain,
      })),
    });
  });

  // ---- monitoring (simulated sensor loop)

  r.post("/:id/monitoring/start", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const body = monitoringSchema.parse(req.body ?? {});
    await svc.monitor.start(s.id, body.mode, body.intervalSec);
    res.json({ active: true, ...body });
  });

  r.post("/:id/monitoring/mode", async (req, res) => {
    const s = await loadShipment(req.params.id);
    const { mode } = modeSchema.parse(req.body);
    await svc.monitor.setMode(s.id, mode);
    res.json({ mode });
  });

  r.post("/:id/monitoring/stop", async (req, res) => {
    const s = await loadShipment(req.params.id);
    await svc.monitor.stop(s.id);
    res.json({ active: false });
  });

  return r;
}
