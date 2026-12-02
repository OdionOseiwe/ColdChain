/**
 * End-to-end demonstration runner.
 *
 *   1. Triggers the scenario via the backend (POST /api/demo/run) and streams step progress.
 *   2. Independently verifies every reported transaction directly against the chain RPCs
 *      (not trusting the backend), and writes an evidence file to deployments/.
 *
 *   API_URL (default http://127.0.0.1:4000/api)
 *   ORIGIN_RPC_URL / REACTIVE_RPC_URL / DESTINATION_RPC_URL   used for independent verification
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, http, parseEventLogs, type Address, type Hex } from "viem";
import { coldChainReactiveAbi, shipmentMonitorAbi, shipmentRegistryAbi } from "../apps/backend/src/abi/index.js";
import { ROOT } from "./lib.js";

const API = process.env.API_URL ?? "http://127.0.0.1:4000/api";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API}${path}`, { ...init, headers: { "content-type": "application/json" } });
  if (!r.ok) throw new Error(`${path} → HTTP ${r.status}: ${await r.text()}`);
  return r.json() as Promise<T>;
}

type Step = { key: string; title: string; status: string; detail?: string };
type Run = { id: string; status: string; shipmentId?: string; criticalAssessmentId?: string; steps: Step[] };
type Endpoint = { configured: boolean; chainId: number; name: string; explorer: string | null; contract: Address | null; isLocal: boolean };
type ChainInfo = { mode: string; origin: Endpoint; reactive: Endpoint; destination: Endpoint };

const ICON: Record<string, string> = { done: "✔", failed: "✘", skipped: "–", running: "…", waiting: "⧗", pending: " " };

const { chain } = await get<{ chain: ChainInfo }>("/config");
console.log(`ColdChain AI end-to-end demo  (API ${API})`);
console.log(
  chain.mode === "disabled"
    ? "Chain mode: DISABLED — off-chain simulation only"
    : `Chain mode: ${chain.origin.name} → ${chain.reactive.configured ? chain.reactive.name : "(reactive not configured)"} → ${chain.destination.configured ? chain.destination.name : "(destination not configured)"}${chain.origin.isLocal ? "  [LOCAL CHAIN SIMULATION]" : ""}`,
);
console.log("Sensor readings in this scenario are SIMULATED.\n");

let run = await get<Run>("/demo/run", { method: "POST" });
const printed = new Map<string, string>();
const t0 = Date.now();
while (true) {
  for (const s of run.steps) {
    const line = `${ICON[s.status] ?? "?"} ${s.title}${s.detail ? `  — ${s.detail}` : ""}`;
    if (printed.get(s.key) !== line && s.status !== "pending") {
      console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${line}`);
      printed.set(s.key, line);
    }
  }
  if (run.status !== "running") break;
  await sleep(2000);
  run = await get<Run>(`/demo/${run.id}`);
}
console.log(`\nDemo ${run.status.toUpperCase()}`);

if (!run.shipmentId) process.exit(run.status === "completed" ? 0 : 1);

// ---------------------------------------------------------------- independent verification
type Alert = { assessmentId: string; riskLevel: string; onchain: { eventId: Hex; origin?: { txHash: Hex | null }; reactive?: { txHash: Hex | null }; destination?: { txHash: Hex | null } } };
const status = await get<{ shipmentIdBytes32: Hex; alerts: Alert[] }>(`/shipments/${run.shipmentId}/onchain-status`);
const alert = status.alerts.find((a) => a.assessmentId === run.criticalAssessmentId) ?? status.alerts[0];
const evidence: Record<string, unknown> = { runId: run.id, at: new Date().toISOString(), chain, shipmentId: status.shipmentIdBytes32, steps: run.steps };

if (alert && chain.mode === "onchain") {
  console.log("\nIndependent on-chain verification (direct RPC reads):");
  const link = (ep: Endpoint, tx: string | null | undefined) => (tx ? (ep.explorer ? `${ep.explorer}/tx/${tx}` : tx) : "—");

  const verify = async (label: string, rpc: string | undefined, ep: Endpoint, tx: Hex | null | undefined, check: (logs: never[]) => boolean) => {
    if (!tx) return console.log(`  ${label}: no transaction recorded`);
    if (!rpc) return console.log(`  ${label}: ${link(ep, tx)} (set RPC env var to verify)`);
    try {
      const c = createPublicClient({ transport: http(rpc) });
      const r = await c.getTransactionReceipt({ hash: tx });
      const ok = r.status === "success" && check(r.logs as never[]);
      console.log(`  ${ok ? "✔" : "✘"} ${label}: ${link(ep, tx)}  (block ${r.blockNumber}, status ${r.status})`);
      evidence[label] = { tx, block: Number(r.blockNumber), verified: ok, url: link(ep, tx) };
    } catch (e) {
      console.log(`  ? ${label}: ${link(ep, tx)} (RPC verification failed: ${(e as Error).message.split("\n")[0]})`);
    }
  };
  const ev = alert.onchain.eventId.toLowerCase();
  await verify("origin", process.env.ORIGIN_RPC_URL, chain.origin, alert.onchain.origin?.txHash, (logs) =>
    parseEventLogs({ abi: shipmentMonitorAbi, eventName: "ShipmentRiskDetected", logs }).some((l) => l.args.eventId.toLowerCase() === ev),
  );
  await verify("reactive", process.env.REACTIVE_RPC_URL, chain.reactive, alert.onchain.reactive?.txHash, (logs) =>
    parseEventLogs({ abi: coldChainReactiveAbi, eventName: "AlertForwarded", logs }).some((l) => l.args.eventId.toLowerCase() === ev),
  );
  await verify("destination", process.env.DESTINATION_RPC_URL, chain.destination, alert.onchain.destination?.txHash, (logs) =>
    parseEventLogs({ abi: shipmentRegistryAbi, eventName: "ShipmentStatusUpdated", logs }).some((l) => l.args.eventId.toLowerCase() === ev),
  );

  if (process.env.DESTINATION_RPC_URL && chain.destination.contract) {
    const c = createPublicClient({ transport: http(process.env.DESTINATION_RPC_URL) });
    const s = await c.readContract({ address: chain.destination.contract, abi: shipmentRegistryAbi, functionName: "getShipmentStatus", args: [status.shipmentIdBytes32] });
    const levels = ["NORMAL", "WARNING", "CRITICAL"];
    console.log(
      `\n  ShipmentRegistry.getShipmentStatus → level ${levels[s.riskLevel]}, score ${s.riskScore}, temp ${s.temperatureC100 / 100} °C, interventionRequired=${s.interventionRequired}, updates=${s.updateCount}`,
    );
    evidence.destinationStatus = { riskLevel: levels[s.riskLevel], riskScore: s.riskScore, temperatureC100: s.temperatureC100, interventionRequired: s.interventionRequired, eventId: s.eventId };
  }
}

mkdirSync(join(ROOT, "deployments"), { recursive: true });
const file = join(ROOT, "deployments", `demo-run-${run.id.slice(0, 8)}.json`);
writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n");
console.log(`\nEvidence written to deployments/${file.split("/deployments/")[1]}`);
process.exit(run.status === "completed" ? 0 : 1);
