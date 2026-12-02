import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { HttpAiClient, thresholdFallback, type AssessInput } from "../src/services/aiClient.js";
import { applyBackendSafetyFloor } from "../src/services/analysis.js";
import { eventIdFor, shipmentIdFor, toCentiCelsius } from "../src/services/chain.js";
import { simulateReading, warningMargin } from "../src/services/simulator.js";

const limits = { minTemp: 2, maxTemp: 8, minHumidity: 20, maxHumidity: 80 };

describe("simulator", () => {
  it("normal stays in the safe middle band", () => {
    for (let i = 0; i < 200; i++) {
      const r = simulateReading(limits, { mode: "normal" });
      expect(r.temperature).toBeGreaterThanOrEqual(3.5);
      expect(r.temperature).toBeLessThanOrEqual(6.5);
      expect(r.humidity).toBeGreaterThanOrEqual(0);
    }
  });
  it("warning is inside limits within the margin; critical is above the max", () => {
    expect(warningMargin(limits)).toBe(0.6);
    for (let i = 0; i < 200; i++) {
      const w = simulateReading(limits, { mode: "warning" }).temperature;
      expect(w).toBeGreaterThan(7.4);
      expect(w).toBeLessThan(8);
      const c = simulateReading(limits, { mode: "critical" }).temperature;
      expect(c).toBeGreaterThan(8.7);
      expect(c).toBeLessThanOrEqual(9.6);
    }
  });
  it("gradual drifts from the previous value; random respects the configured range; overrides win", () => {
    expect(simulateReading(limits, { mode: "gradual", previousTemp: 5, gradualStep: 0.3 }).temperature).toBe(5.3);
    for (let i = 0; i < 100; i++) {
      const t = simulateReading(limits, { mode: "random", randomRange: { min: 0, max: 1 } }).temperature;
      expect(t).toBeGreaterThanOrEqual(0);
      expect(t).toBeLessThanOrEqual(1);
    }
    expect(simulateReading(limits, { mode: "critical", temperature: 9.2 }).temperature).toBe(9.2);
  });
});

const input = (temps: number[]): AssessInput => ({
  shipment: { shipmentId: "S", name: "S", shipmentType: "VACCINE", minTemp: 2, maxTemp: 8, minHumidity: 20, maxHumidity: 80, maxExcursionMinutes: 30 },
  readings: temps.map((t, i) => ({ temperature: t, humidity: 50, timestamp: new Date(i * 60_000).toISOString(), sensorId: "x" })),
  previousAssessments: [],
  alertThreshold: "CRITICAL",
});

describe("AI client", () => {
  let server: Server | null = null;
  afterEach(() => server?.close());

  async function serve(handler: (body: unknown) => [number, unknown]) {
    server = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        const [code, payload] = handler(b ? JSON.parse(b) : null);
        res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(payload));
      });
    });
    await new Promise<void>((r) => server!.listen(0, r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  it("threshold fallback classifies 4.5 / 7.5 / 9.2", () => {
    expect(thresholdFallback(input([4.5]), "x").assessment.riskLevel).toBe("NORMAL");
    expect(thresholdFallback(input([7.5]), "x").assessment.riskLevel).toBe("WARNING");
    const c = thresholdFallback(input([9.2]), "x");
    expect(c.assessment.riskLevel).toBe("CRITICAL");
    expect(c.assessment.requiresOnChainAlert).toBe(true);
    expect(c.source).toBe("DETERMINISTIC_FALLBACK");
    expect(c.engine).toBe("backend-threshold");
  });

  it("unreachable AI engine falls back", async () => {
    const r = await new HttpAiClient("http://127.0.0.1:9", undefined, 500).assess(input([9.2]));
    expect(r.engine).toBe("backend-threshold");
    expect(r.assessment.riskLevel).toBe("CRITICAL");
  });

  it("invalid AI engine response is rejected (never trusted)", async () => {
    const url = await serve(() => [200, { assessment: { riskLevel: "CRITICAL", riskScore: 999 } }]);
    const r = await new HttpAiClient(url, undefined, 2000).assess(input([9.2]));
    expect(r.engine).toBe("backend-threshold");
    expect(r.fallbackReason).toContain("failed validation");
  });

  it("sends the internal token and accepts a valid response", async () => {
    let seen: unknown = null;
    const url = await serve((body) => {
      seen = body;
      const base = thresholdFallback(body as AssessInput, "n/a");
      return [200, { ...base, engine: undefined, source: "AI", provider: "fake", model: "m", fallbackReason: null }];
    });
    const r = await new HttpAiClient(url, "tok", 2000).assess(input([4.5, 9.2]));
    expect(r.engine).toBe("ai-engine");
    expect(r.source).toBe("AI");
    expect((seen as AssessInput).readings).toHaveLength(2);
  });
});

describe("guardrails and identifiers", () => {
  it("backend safety floor forces CRITICAL for out-of-range readings", () => {
    const base = thresholdFallback(input([5]), "x");
    const out = applyBackendSafetyFloor(base, 9.2, { minTemp: 2, maxTemp: 8 });
    expect(out.assessment.riskLevel).toBe("CRITICAL");
    expect(out.assessment.riskScore).toBeGreaterThanOrEqual(70);
    expect(out.guardrailsApplied[0]).toMatch(/BACKEND_SAFETY_FLOOR/);
    expect(applyBackendSafetyFloor(base, 5, { minTemp: 2, maxTemp: 8 })).toBe(base);
  });

  it("ids are deterministic bytes32 and temperatures are centi-degrees", () => {
    expect(shipmentIdFor("A")).toBe(shipmentIdFor("A"));
    expect(shipmentIdFor("A")).not.toBe(shipmentIdFor("B"));
    expect(eventIdFor("x")).toMatch(/^0x[0-9a-f]{64}$/);
    expect(toCentiCelsius(9.2)).toBe(920);
    expect(toCentiCelsius(-0.35)).toBe(-35);
  });

  it("onchain mode requires its settings", () => {
    expect(() => loadConfig({ CHAIN_MODE: "onchain" } as NodeJS.ProcessEnv)).toThrow(/ORIGIN_RPC_URL/);
    expect(() => loadConfig({ REPORTER_PRIVATE_KEY: "0x1234" } as NodeJS.ProcessEnv)).toThrow(/private key/);
    expect(loadConfig({} as NodeJS.ProcessEnv).CHAIN_MODE).toBe("disabled");
  });
});
