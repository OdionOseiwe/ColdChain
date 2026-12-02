import { Reading, Shipment, type ShipmentDoc, type SimMode } from "../models/index.js";
import { simulateReading, type SimOptions } from "./simulator.js";

export interface ReadingInput {
  temperature: number;
  humidity: number;
  timestamp?: Date;
  sensorId?: string;
}

export async function addReadings(
  shipment: ShipmentDoc,
  inputs: ReadingInput[],
  meta: { simulated: boolean; mode?: SimMode | null },
) {
  const now = Date.now();
  const docs = inputs.map((r, i) => ({
    shipment: shipment._id,
    temperature: r.temperature,
    humidity: r.humidity,
    // Keep ordering stable for batches submitted without timestamps.
    timestamp: r.timestamp ?? new Date(now - (inputs.length - 1 - i) * 1000),
    sensorId: r.sensorId ?? `SIM-${shipment.code}`,
    simulated: meta.simulated,
    simulationMode: meta.mode ?? null,
  }));
  const saved = await Reading.insertMany(docs);
  const latest = saved.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
  if (!shipment.lastReading?.timestamp || latest.timestamp >= shipment.lastReading.timestamp) {
    await Shipment.updateOne(
      { _id: shipment._id },
      { lastReading: { temperature: latest.temperature, humidity: latest.humidity, timestamp: latest.timestamp } },
    );
    shipment.lastReading = { temperature: latest.temperature, humidity: latest.humidity, timestamp: latest.timestamp };
  }
  return saved;
}

/** Generate `count` simulated readings, chaining each from the previous temperature. */
export function generateSimulated(
  shipment: ShipmentDoc,
  count: number,
  opts: Omit<SimOptions, "previousTemp"> & { spacingSec?: number; startAt?: Date },
): ReadingInput[] {
  const limits = {
    minTemp: shipment.minTemp,
    maxTemp: shipment.maxTemp,
    minHumidity: shipment.minHumidity ?? 20,
    maxHumidity: shipment.maxHumidity ?? 80,
  };
  const spacing = (opts.spacingSec ?? 60) * 1000;
  const end = opts.startAt ? opts.startAt.getTime() + spacing * (count - 1) : Date.now();
  let prev = shipment.lastReading?.temperature ?? undefined;
  const out: ReadingInput[] = [];
  for (let i = 0; i < count; i++) {
    const r = simulateReading(limits, { ...opts, previousTemp: prev ?? undefined });
    prev = r.temperature;
    out.push({ ...r, timestamp: new Date(end - (count - 1 - i) * spacing), sensorId: `SIM-${shipment.code}` });
  }
  return out;
}
