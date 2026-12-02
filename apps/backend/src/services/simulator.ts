import type { SimMode } from "../models/index.js";

/**
 * Sensor simulator. Produces SIMULATED readings only; every generated reading is stored with
 * `simulated: true` so it is never confused with real sensor or on-chain data.
 */
export interface Limits {
  minTemp: number;
  maxTemp: number;
  minHumidity: number;
  maxHumidity: number;
}

export interface SimOptions {
  mode: SimMode;
  previousTemp?: number;
  /** Explicit temperature override (e.g. the 9.2 °C demo reading). */
  temperature?: number;
  /** Range for `random` mode; defaults to 1 °C beyond the limits on each side. */
  randomRange?: { min: number; max: number };
  /** °C per reading for `gradual` mode (positive = warming). */
  gradualStep?: number;
  rng?: () => number;
}

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function warningMargin(l: Limits): number {
  return Math.max(0.5, round((l.maxTemp - l.minTemp) * 0.1));
}

export function simulateReading(l: Limits, opts: SimOptions): { temperature: number; humidity: number } {
  const rng = opts.rng ?? Math.random;
  const width = l.maxTemp - l.minTemp;
  const mid = (l.maxTemp + l.minTemp) / 2;
  const margin = warningMargin(l);
  const between = (a: number, b: number) => a + (b - a) * rng();

  let temperature: number;
  if (opts.temperature !== undefined) {
    temperature = opts.temperature;
  } else {
    switch (opts.mode) {
      case "normal": {
        const lo = l.minTemp + width * 0.25;
        const hi = l.maxTemp - width * 0.25;
        const base = opts.previousTemp !== undefined ? clamp(opts.previousTemp, lo, hi) : mid;
        temperature = clamp(base + between(-0.3, 0.3), lo, hi);
        break;
      }
      case "warning":
        // Inside the limits but within the warning margin of the upper limit.
        temperature = between(l.maxTemp - margin + 0.05, l.maxTemp - 0.05);
        break;
      case "critical":
        temperature = l.maxTemp + between(0.8, 1.6);
        break;
      case "gradual": {
        const step = opts.gradualStep ?? between(0.2, 0.4);
        temperature = (opts.previousTemp ?? mid) + step;
        break;
      }
      case "random": {
        const r = opts.randomRange ?? { min: l.minTemp - 1, max: l.maxTemp + 1 };
        temperature = between(r.min, r.max);
        break;
      }
    }
  }

  const hMid = (l.minHumidity + l.maxHumidity) / 2;
  const humidity = clamp(hMid + between(-6, 6), 0, 100);
  return { temperature: round(clamp(temperature, -100, 100)), humidity: round(humidity, 1) };
}
