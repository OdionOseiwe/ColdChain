import { logger } from "../logger.js";
import { Shipment, type ShipmentDoc, type SimMode } from "../models/index.js";
import type { AnalysisService } from "./analysis.js";
import { addReadings, generateSimulated } from "./readings.js";

const ANALYZE_EVERY_MS = 15_000;

/**
 * Live monitoring loop: emits one SIMULATED reading per interval for each monitored shipment and
 * runs an analysis on every out-of-range reading, or at most every 15 s otherwise.
 */
export class MonitorService {
  private timers = new Map<string, NodeJS.Timeout>();
  private busy = new Set<string>();

  constructor(private readonly analysis: AnalysisService) {}

  isActive(id: string) {
    return this.timers.has(id);
  }

  async start(id: string, mode: SimMode, intervalSec: number) {
    this.stopTimer(id);
    await Shipment.updateOne({ _id: id }, { monitoring: { active: true, mode, intervalSec } });
    const t = setInterval(() => void this.tick(id), intervalSec * 1000);
    t.unref?.();
    this.timers.set(id, t);
    void this.tick(id);
  }

  async setMode(id: string, mode: SimMode) {
    await Shipment.updateOne({ _id: id }, { "monitoring.mode": mode });
  }

  async stop(id: string) {
    this.stopTimer(id);
    await Shipment.updateOne({ _id: id }, { "monitoring.active": false });
  }

  stopAll() {
    for (const id of [...this.timers.keys()]) this.stopTimer(id);
  }

  private stopTimer(id: string) {
    const t = this.timers.get(id);
    if (t) clearInterval(t);
    this.timers.delete(id);
  }

  private async tick(id: string) {
    if (this.busy.has(id)) return;
    this.busy.add(id);
    try {
      const s = (await Shipment.findById(id)) as ShipmentDoc | null;
      if (!s || !s.monitoring?.active) return this.stopTimer(id);
      const mode = (s.monitoring.mode ?? "normal") as SimMode;
      const [r] = generateSimulated(s, 1, { mode });
      await addReadings(s, [r!], { simulated: true, mode });
      const outOfRange = r!.temperature > s.maxTemp || r!.temperature < s.minTemp;
      const last = s.lastAssessmentAt?.getTime() ?? 0;
      if (outOfRange || Date.now() - last >= ANALYZE_EVERY_MS) {
        await this.analysis.analyze(id);
      }
    } catch (err) {
      logger.warn({ shipment: id, err: String(err) }, "monitor tick failed");
    } finally {
      this.busy.delete(id);
    }
  }
}
