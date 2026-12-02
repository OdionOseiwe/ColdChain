import { z } from "zod";
import { SHIPMENT_TYPES, SIM_MODES } from "../models/index.js";

const temp = z.number().finite().min(-100).max(100);
const humidity = z.number().finite().min(0).max(100);

export const createShipmentSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    shipmentType: z.enum(SHIPMENT_TYPES).default("OTHER"),
    origin: z.string().trim().max(120).default(""),
    destination: z.string().trim().max(120).default(""),
    minTemp: temp,
    maxTemp: temp,
    minHumidity: humidity.default(20),
    maxHumidity: humidity.default(80),
    maxExcursionMinutes: z.number().min(0).max(10_080).default(30),
    alertThreshold: z.enum(["WARNING", "CRITICAL"]).default("CRITICAL"),
  })
  .refine((s) => s.minTemp < s.maxTemp, { message: "minTemp must be lower than maxTemp", path: ["minTemp"] })
  .refine((s) => s.minHumidity < s.maxHumidity, {
    message: "minHumidity must be lower than maxHumidity",
    path: ["minHumidity"],
  });
export type CreateShipmentInput = z.infer<typeof createShipmentSchema>;

export const objectIdParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, "invalid shipment id") });

const readingInput = z.strictObject({
  temperature: temp,
  humidity,
  timestamp: z.coerce.date().optional(),
  sensorId: z.string().trim().min(1).max(64).optional(),
});

/** Receive sensor readings (from a device/gateway). Max 100 per request. */
export const postReadingsSchema = z.strictObject({
  readings: z.array(readingInput).min(1).max(100),
  analyze: z.boolean().default(false),
});

/** Generate SIMULATED readings. */
export const simulateSchema = z.strictObject({
  mode: z.enum(SIM_MODES),
  count: z.number().int().min(1).max(50).default(1),
  spacingSec: z.number().int().min(1).max(3600).default(60),
  temperature: temp.optional(),
  randomRange: z.strictObject({ min: temp, max: temp }).optional(),
  gradualStep: z.number().min(-5).max(5).optional(),
  analyze: z.boolean().default(true),
});

export const monitoringSchema = z.strictObject({
  mode: z.enum(SIM_MODES).default("normal"),
  intervalSec: z.number().int().min(2).max(300).default(5),
});

export const modeSchema = z.strictObject({ mode: z.enum(SIM_MODES) });

export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
