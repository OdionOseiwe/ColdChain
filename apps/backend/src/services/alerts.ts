import type { Hex } from "viem";
import { logger } from "../logger.js";
import { Assessment, Shipment, type AssessmentDoc, type ShipmentDoc } from "../models/index.js";
import type { AlertQueue } from "./analysis.js";
import { describeChainError, toCentiCelsius, type ChainService } from "./chain.js";

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 30_000;
// Small rewind so a cross-chain log landing in the same block we sampled is never missed.
const BLOCK_REWIND = 5;

export interface TrackerOptions {
  intervalMs: number;
  crossChainTimeoutMinutes: number;
  txConfirmationTimeoutMs: number;
}

/**
 * Submits qualifying alerts to ShipmentMonitor on the origin chain and then follows them across
 * Reactive Network and the destination chain using real on-chain logs. Nothing here fabricates a
 * cross-chain result: a step is only marked DONE when the corresponding log has been observed.
 */
export class AlertService implements AlertQueue {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private inflight = new Set<string>();

  constructor(
    private readonly chain: ChainService,
    private readonly opts: TrackerOptions,
  ) {}

  async submit(assessmentId: string): Promise<void> {
    if (this.inflight.has(assessmentId)) return;
    this.inflight.add(assessmentId);
    try {
      await this.doSubmit(assessmentId);
    } finally {
      this.inflight.delete(assessmentId);
    }
  }

  private async doSubmit(assessmentId: string): Promise<void> {
    const a = (await Assessment.findById(assessmentId)) as AssessmentDoc | null;
    if (!a || !a.onchain?.eventId) return;
    if (!["QUEUED", "FAILED"].includes(a.onchain.status)) return;
    const shipment = (await Shipment.findById(a.shipment)) as ShipmentDoc | null;
    if (!shipment) return;
    const info = this.chain.info();
    const eventId = a.onchain.eventId as Hex;

    // Sample cross-chain heights before sending so the tracker knows where to start searching.
    const heights = await this.chain.crossChainBlockHeights().catch(() => ({ reactive: null, destination: null }));
    await Assessment.updateOne(
      { _id: a._id },
      {
        $set: {
          "onchain.status": "SUBMITTED",
          "onchain.error": null,
          "onchain.origin.chainId": info.origin.chainId,
          "onchain.origin.submittedAt": new Date(),
          "onchain.reactive.chainId": info.reactive.chainId,
          "onchain.reactive.status": info.reactive.configured ? "PENDING" : "NOT_CONFIGURED",
          "onchain.reactive.searchFromBlock": heights.reactive !== null ? Math.max(0, heights.reactive - BLOCK_REWIND) : null,
          "onchain.destination.chainId": info.destination.chainId,
          "onchain.destination.status": info.destination.configured ? "PENDING" : "NOT_CONFIGURED",
          "onchain.destination.searchFromBlock":
            heights.destination !== null ? Math.max(0, heights.destination - BLOCK_REWIND) : null,
        },
        $inc: { "onchain.attempts": 1 },
      },
    );

    try {
      const reg = await this.chain.ensureRegistered(
        shipment.onchain!.shipmentIdBytes32 as Hex,
        shipment.minTemp,
        shipment.maxTemp,
      );
      if (!shipment.onchain?.registered || reg.txHash) {
        await Shipment.updateOne(
          { _id: shipment._id },
          {
            "onchain.registered": true,
            ...(reg.txHash ? { "onchain.registerTxHash": reg.txHash } : {}),
          },
        );
      }
      const ev = await this.chain.reportRisk({
        shipmentId: shipment.onchain!.shipmentIdBytes32 as Hex,
        eventId,
        riskLevel: a.riskLevel === "CRITICAL" ? "CRITICAL" : "WARNING",
        temperatureC100: toCentiCelsius(a.temperatureAtAssessment),
        riskScore: a.riskScore,
        assessmentHash: a.onchain.assessmentHash as Hex,
      });
      await this.markConfirmed(a._id.toHexString(), ev);
    } catch (err) {
      const msg = describeChainError(err);
      // Idempotency: a previous attempt may have landed even though we saw an error.
      const recovered = await this.recoverIfProcessed(a._id.toHexString(), eventId).catch(() => false);
      if (!recovered) {
        logger.warn({ assessment: assessmentId, err: msg }, "origin-chain submission failed");
        await Assessment.updateOne({ _id: a._id }, { $set: { "onchain.status": "FAILED", "onchain.error": msg } });
      }
    }
  }

  private async markConfirmed(id: string, ev: { txHash: Hex; blockNumber: number; logIndex: number }) {
    await Assessment.updateOne(
      { _id: id },
      {
        $set: {
          "onchain.status": "CONFIRMED",
          "onchain.error": null,
          "onchain.origin.txHash": ev.txHash,
          "onchain.origin.blockNumber": ev.blockNumber,
          "onchain.origin.logIndex": ev.logIndex,
          "onchain.origin.confirmedAt": new Date(),
        },
      },
    );
    logger.info({ assessment: id, tx: ev.txHash }, "ShipmentRiskDetected confirmed on origin chain");
  }

  private async recoverIfProcessed(id: string, eventId: Hex): Promise<boolean> {
    if (!(await this.chain.isEventProcessed(eventId))) return false;
    const ev = await this.chain.findOriginEvent(eventId);
    if (!ev) return false;
    await this.markConfirmed(id, ev);
    return true;
  }

  // ------------------------------------------------------------------ tracker loop

  start(): void {
    if (this.timer || !this.chain.enabled) return;
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.ticking || !this.chain.enabled) return;
    this.ticking = true;
    try {
      await this.retryFailed();
      await this.resolveStuckSubmissions();
      await this.followCrossChain();
    } catch (err) {
      logger.error({ err: String(err) }, "tracker tick failed");
    } finally {
      this.ticking = false;
    }
  }

  private async retryFailed() {
    const due = await Assessment.find({
      "onchain.status": "FAILED",
      "onchain.attempts": { $lt: MAX_ATTEMPTS },
      updatedAt: { $lte: new Date(Date.now() - RETRY_AFTER_MS) },
    }).limit(5);
    for (const a of due) await this.submit(a._id.toHexString());
  }

  private async resolveStuckSubmissions() {
    const stuck = await Assessment.find({
      "onchain.status": "SUBMITTED",
      "onchain.origin.submittedAt": { $lte: new Date(Date.now() - this.opts.txConfirmationTimeoutMs * 2) },
    }).limit(5);
    for (const a of stuck) {
      if (this.inflight.has(a._id.toHexString())) continue;
      const ok = await this.recoverIfProcessed(a._id.toHexString(), a.onchain!.eventId as Hex).catch(() => false);
      if (!ok) {
        await Assessment.updateOne(
          { _id: a._id },
          { $set: { "onchain.status": "FAILED", "onchain.error": "confirmation timed out" } },
        );
      }
    }
  }

  private async followCrossChain() {
    const pending = (await Assessment.find({
      "onchain.status": "CONFIRMED",
      $or: [{ "onchain.reactive.status": "PENDING" }, { "onchain.destination.status": "PENDING" }],
    })
      .sort({ createdAt: 1 })
      .limit(10)) as AssessmentDoc[];
    if (!pending.length) return;

    const timeoutMs = this.opts.crossChainTimeoutMinutes * 60_000;
    let heights: { reactive: number | null; destination: number | null } | null = null;

    for (const a of pending) {
      const o = a.onchain!;
      const eventId = o.eventId as Hex;
      const age = Date.now() - (o.origin?.confirmedAt?.getTime() ?? Date.now());
      const set: Record<string, unknown> = {};

      if (o.reactive?.searchFromBlock == null || o.destination?.searchFromBlock == null) {
        heights ??= await this.chain.crossChainBlockHeights();
        // Unknown start height (RPC was down at submission): look back a safe window.
        if (o.reactive?.searchFromBlock == null && heights.reactive !== null)
          set["onchain.reactive.searchFromBlock"] = Math.max(0, heights.reactive - 500);
        if (o.destination?.searchFromBlock == null && heights.destination !== null)
          set["onchain.destination.searchFromBlock"] = Math.max(0, heights.destination - 5_000);
      }

      try {
        if (o.reactive?.status === "PENDING") {
          const from = (set["onchain.reactive.searchFromBlock"] as number | undefined) ?? o.reactive.searchFromBlock;
          const hit = from != null ? await this.chain.findReactiveForward(eventId, from) : null;
          if (hit) {
            Object.assign(set, {
              "onchain.reactive.status": "DONE",
              "onchain.reactive.txHash": hit.txHash,
              "onchain.reactive.blockNumber": hit.blockNumber,
              "onchain.reactive.seenAt": new Date(),
            });
            logger.info({ eventId, tx: hit.txHash }, "Reactive Network forwarded alert");
          } else if (age > timeoutMs) set["onchain.reactive.status"] = "TIMEOUT";
        }
        if (o.destination?.status === "PENDING") {
          const from =
            (set["onchain.destination.searchFromBlock"] as number | undefined) ?? o.destination.searchFromBlock;
          const hit = from != null ? await this.chain.findDestinationUpdate(eventId, from) : null;
          if (hit) {
            Object.assign(set, {
              "onchain.destination.status": "DONE",
              "onchain.destination.txHash": hit.txHash,
              "onchain.destination.blockNumber": hit.blockNumber,
              "onchain.destination.deliveredAt": new Date(),
            });
            logger.info({ eventId, tx: hit.txHash }, "destination callback observed");
            await this.refreshDestinationStatus(a.shipment.toString());
          } else if (age > timeoutMs) set["onchain.destination.status"] = "TIMEOUT";
        }
      } catch (err) {
        logger.warn({ eventId, err: describeChainError(err) }, "cross-chain lookup failed; will retry");
      }
      if (Object.keys(set).length) await Assessment.updateOne({ _id: a._id }, { $set: set });
    }
  }

  /** Read ShipmentRegistry and cache it on the shipment. Returns null if unavailable. */
  async refreshDestinationStatus(shipmentId: string) {
    const s = (await Shipment.findById(shipmentId)) as ShipmentDoc | null;
    if (!s || !this.chain.enabled) return null;
    const status = await this.chain.readDestinationStatus(s.onchain!.shipmentIdBytes32 as Hex);
    if (status) {
      await Shipment.updateOne(
        { _id: s._id },
        {
          destinationStatus: {
            riskLevel: status.riskLevel,
            riskScore: status.riskScore,
            interventionRequired: status.interventionRequired,
            eventId: status.eventId,
            updatedAt: new Date(status.updatedAt * 1000),
          },
        },
      );
    }
    return status;
  }
}
