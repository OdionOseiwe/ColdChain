/**
 * Integration test of ViemChainService against a REAL local EVM node (Anvil) running the compiled
 * ShipmentMonitor. Run with: ANVIL_RPC_URL=http://127.0.0.1:8545 npx vitest run test/chain.anvil.test.ts
 * Skipped when ANVIL_RPC_URL is not set.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { eventIdFor, shipmentIdFor, ViemChainService } from "../src/services/chain.js";

const RPC = process.env.ANVIL_RPC_URL;
// Anvil's well-known development keys (public; never hold real funds).
const DEPLOYER = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const REPORTER = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

describe.skipIf(!RPC)("ViemChainService on Anvil", () => {
  let svc: ViemChainService;
  let monitor: Address;

  beforeAll(async () => {
    const art = JSON.parse(readFileSync(join(__dirname, "../../../contracts/out/ShipmentMonitor.sol/ShipmentMonitor.json"), "utf8"));
    const account = privateKeyToAccount(DEPLOYER);
    const wallet = createWalletClient({ account, chain: anvil, transport: http(RPC) });
    const pub = createPublicClient({ chain: anvil, transport: http(RPC) });
    const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [privateKeyToAccount(REPORTER).address] });
    monitor = (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
    svc = new ViemChainService(
      loadConfig({
        CHAIN_MODE: "onchain",
        ORIGIN_RPC_URL: RPC,
        ORIGIN_CHAIN_ID: "31337",
        REPORTER_PRIVATE_KEY: REPORTER,
        SHIPMENT_MONITOR_ADDRESS: monitor,
      } as NodeJS.ProcessEnv),
    );
  });

  it("registers once even under concurrent callers", async () => {
    const id = shipmentIdFor(`race-${Date.now()}`);
    const results = await Promise.all([svc.ensureRegistered(id, 2, 8), svc.ensureRegistered(id, 2, 8), svc.ensureRegistered(id, 2, 8)]);
    expect(results.filter((r) => r.txHash !== null)).toHaveLength(1);
  });

  it("reports a risk, verifies the event in the receipt, and is idempotent", async () => {
    const id = shipmentIdFor(`report-${Date.now()}`);
    await svc.ensureRegistered(id, 2, 8);
    const eventId = eventIdFor(`a-${Date.now()}`);
    const ev = await svc.reportRisk({ shipmentId: id, eventId, riskLevel: "CRITICAL", temperatureC100: 920, riskScore: 90, assessmentHash: `0x${"ab".repeat(32)}` as Hex });
    expect(ev.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(await svc.isEventProcessed(eventId)).toBe(true);
    const found = await svc.findOriginEvent(eventId, ev.blockNumber - 1);
    expect(found?.txHash).toBe(ev.txHash);

    await expect(
      svc.reportRisk({ shipmentId: id, eventId, riskLevel: "CRITICAL", temperatureC100: 920, riskScore: 90, assessmentHash: `0x${"ab".repeat(32)}` as Hex }),
    ).rejects.toThrow(/EventAlreadyProcessed/);
  });

  it("surfaces decoded contract reverts", async () => {
    await expect(
      svc.reportRisk({ shipmentId: shipmentIdFor("never-registered"), eventId: eventIdFor("x"), riskLevel: "WARNING", temperatureC100: 790, riskScore: 50, assessmentHash: `0x${"00".repeat(32)}` as Hex }),
    ).rejects.toThrow(/ShipmentNotRegistered/);
  });

  it("reports cross-chain hops as not configured in local mode", async () => {
    const info = svc.info();
    expect(info.origin.isLocal).toBe(true);
    expect(info.reactive.configured).toBe(false);
    expect(info.destination.configured).toBe(false);
    expect(await svc.findReactiveForward(eventIdFor("x"), 0)).toBeNull();
    expect(await svc.readDestinationStatus(shipmentIdFor("x"))).toBeNull();
  });
});
