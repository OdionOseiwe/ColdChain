import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  parseEventLogs,
  stringToHex,
  BaseError,
  ContractFunctionRevertedError,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { anvil, baseSepolia, reactiveTestnet, unichainSepolia } from "viem/chains";
import { coldChainReactiveAbi, shipmentMonitorAbi, shipmentRegistryAbi } from "../abi/index.js";
import type { Config } from "../config.js";
import { logger } from "../logger.js";

export const RISK_LEVEL_CODE = { NORMAL: 0, WARNING: 1, CRITICAL: 2 } as const;
const LEVEL_NAME = ["NORMAL", "WARNING", "CRITICAL"] as const;

const KNOWN_CHAINS: Record<number, Chain> = {
  [baseSepolia.id]: baseSepolia,
  [unichainSepolia.id]: unichainSepolia,
  [reactiveTestnet.id]: reactiveTestnet,
  [anvil.id]: anvil,
};

export function chainMeta(chainId: number): { name: string; explorer: string | null; isTestnet: boolean; isLocal: boolean } {
  const c = KNOWN_CHAINS[chainId];
  return {
    name: chainId === anvil.id ? "Local Anvil (simulation)" : (c?.name ?? `Chain ${chainId}`),
    explorer: c?.blockExplorers?.default.url ?? null,
    isTestnet: chainId !== anvil.id,
    isLocal: chainId === anvil.id,
  };
}

function chainFor(chainId: number, rpcUrl: string): Chain {
  const known = KNOWN_CHAINS[chainId];
  if (known) return { ...known, rpcUrls: { default: { http: [rpcUrl] } } };
  return defineChain({
    id: chainId,
    name: `Chain ${chainId}`,
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

/** Deterministic bytes32 shipment identifier derived from the off-chain shipment code. */
export function shipmentIdFor(code: string): Hex {
  return keccak256(stringToHex(`coldchain:shipment:${code}`));
}

/** Deterministic, unique bytes32 event identifier for an assessment. */
export function eventIdFor(assessmentId: string): Hex {
  return keccak256(stringToHex(`coldchain:assessment:${assessmentId}`));
}

export const toCentiCelsius = (t: number) => Math.round(t * 100);

export interface ChainEndpointInfo {
  configured: boolean;
  chainId: number;
  name: string;
  explorer: string | null;
  contract: Address | null;
  isLocal: boolean;
}

export interface ChainInfo {
  mode: "disabled" | "onchain";
  reporter: Address | null;
  origin: ChainEndpointInfo;
  reactive: ChainEndpointInfo;
  destination: ChainEndpointInfo;
}

export interface ReportRiskParams {
  shipmentId: Hex;
  eventId: Hex;
  riskLevel: "WARNING" | "CRITICAL";
  temperatureC100: number;
  riskScore: number;
  assessmentHash: Hex;
}

export interface OriginEvent {
  txHash: Hex;
  blockNumber: number;
  logIndex: number;
}

export interface CrossChainHit {
  txHash: Hex;
  blockNumber: number;
}

export interface DestinationStatus {
  shipmentId: Hex;
  riskLevel: (typeof LEVEL_NAME)[number];
  riskScore: number;
  temperatureC100: number;
  eventId: Hex;
  originTimestamp: number;
  updatedAt: number;
  interventionRequired: boolean;
  originTxHash: Hex;
  originBlockNumber: number;
  updateCount: number;
}

export interface ChainService {
  readonly enabled: boolean;
  info(): ChainInfo;
  ensureRegistered(shipmentId: Hex, minTemp: number, maxTemp: number): Promise<{ txHash: Hex | null }>;
  reportRisk(p: ReportRiskParams): Promise<OriginEvent>;
  findOriginEvent(eventId: Hex, fromBlock?: number): Promise<OriginEvent | null>;
  isEventProcessed(eventId: Hex): Promise<boolean>;
  crossChainBlockHeights(): Promise<{ reactive: number | null; destination: number | null }>;
  findReactiveForward(eventId: Hex, fromBlock: number): Promise<CrossChainHit | null>;
  findDestinationUpdate(eventId: Hex, fromBlock: number): Promise<CrossChainHit | null>;
  readDestinationStatus(shipmentId: Hex): Promise<DestinationStatus | null>;
}

/** Off-chain-only mode. Nothing is sent anywhere; the UI shows alerts as "chain disabled". */
export class DisabledChainService implements ChainService {
  readonly enabled = false;
  constructor(private readonly cfg: Config) {}
  info(): ChainInfo {
    const ep = (chainId: number): ChainEndpointInfo => ({
      configured: false,
      chainId,
      contract: null,
      ...chainMeta(chainId),
    });
    return {
      mode: "disabled",
      reporter: null,
      origin: ep(this.cfg.ORIGIN_CHAIN_ID),
      reactive: ep(this.cfg.REACTIVE_CHAIN_ID),
      destination: ep(this.cfg.DESTINATION_CHAIN_ID),
    };
  }
  private off(): never {
    throw new Error("chain integration disabled (CHAIN_MODE=disabled)");
  }
  ensureRegistered(): Promise<{ txHash: Hex | null }> {
    return this.off();
  }
  reportRisk(): Promise<OriginEvent> {
    return this.off();
  }
  async findOriginEvent() {
    return null;
  }
  async isEventProcessed() {
    return false;
  }
  async crossChainBlockHeights() {
    return { reactive: null, destination: null };
  }
  async findReactiveForward() {
    return null;
  }
  async findDestinationUpdate() {
    return null;
  }
  async readDestinationStatus() {
    return null;
  }
}

const LOG_CHUNK = 2_000n;

export class ViemChainService implements ChainService {
  readonly enabled = true;
  private readonly account: PrivateKeyAccount;
  private readonly origin: PublicClient;
  private readonly wallet: WalletClient;
  private readonly reactive: PublicClient | null;
  private readonly destination: PublicClient | null;
  private readonly monitor: Address;
  private txQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly cfg: Config) {
    if (!cfg.ORIGIN_RPC_URL || !cfg.REPORTER_PRIVATE_KEY || !cfg.SHIPMENT_MONITOR_ADDRESS) {
      throw new Error("ViemChainService requires ORIGIN_RPC_URL, REPORTER_PRIVATE_KEY, SHIPMENT_MONITOR_ADDRESS");
    }
    this.account = privateKeyToAccount(cfg.REPORTER_PRIVATE_KEY as Hex);
    this.monitor = cfg.SHIPMENT_MONITOR_ADDRESS as Address;
    const originChain = chainFor(cfg.ORIGIN_CHAIN_ID, cfg.ORIGIN_RPC_URL);
    const transport = (url: string) => http(url, { retryCount: 3, retryDelay: 500, timeout: 20_000 });
    this.origin = createPublicClient({ chain: originChain, transport: transport(cfg.ORIGIN_RPC_URL), pollingInterval: 1_000 });
    this.wallet = createWalletClient({ account: this.account, chain: originChain, transport: transport(cfg.ORIGIN_RPC_URL) });
    this.reactive =
      cfg.REACTIVE_RPC_URL && cfg.COLDCHAIN_REACTIVE_ADDRESS
        ? createPublicClient({
            chain: chainFor(cfg.REACTIVE_CHAIN_ID, cfg.REACTIVE_RPC_URL),
            transport: transport(cfg.REACTIVE_RPC_URL),
          })
        : null;
    this.destination =
      cfg.DESTINATION_RPC_URL && cfg.SHIPMENT_REGISTRY_ADDRESS
        ? createPublicClient({
            chain: chainFor(cfg.DESTINATION_CHAIN_ID, cfg.DESTINATION_RPC_URL),
            transport: transport(cfg.DESTINATION_RPC_URL),
          })
        : null;
  }

  info(): ChainInfo {
    const c = this.cfg;
    return {
      mode: "onchain",
      reporter: this.account.address,
      origin: {
        configured: true,
        chainId: c.ORIGIN_CHAIN_ID,
        contract: this.monitor,
        ...chainMeta(c.ORIGIN_CHAIN_ID),
      },
      reactive: {
        configured: this.reactive !== null,
        chainId: c.REACTIVE_CHAIN_ID,
        contract: (c.COLDCHAIN_REACTIVE_ADDRESS as Address) ?? null,
        ...chainMeta(c.REACTIVE_CHAIN_ID),
      },
      destination: {
        configured: this.destination !== null,
        chainId: c.DESTINATION_CHAIN_ID,
        contract: (c.SHIPMENT_REGISTRY_ADDRESS as Address) ?? null,
        ...chainMeta(c.DESTINATION_CHAIN_ID),
      },
    };
  }

  /** Serialise writes from the single reporter key so nonces never collide. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.txQueue.then(fn, fn);
    this.txQueue = run.catch(() => undefined);
    return run;
  }

  private write(functionName: "registerShipment" | "reportShipmentRisk", args: readonly unknown[]) {
    return this.enqueue(() => this.sendAndWait(functionName, args));
  }

  /** Simulate (to surface decoded reverts), send, and wait for a successful receipt. Not queued. */
  private async sendAndWait(functionName: "registerShipment" | "reportShipmentRisk", args: readonly unknown[]) {
    {
      try {
        const { request } = await this.origin.simulateContract({
          address: this.monitor,
          abi: shipmentMonitorAbi,
          functionName,
          args: args as never,
          account: this.account,
        });
        const hash = await this.wallet.writeContract(request);
        const receipt = await this.origin.waitForTransactionReceipt({
          hash,
          timeout: this.cfg.TX_CONFIRMATION_TIMEOUT_MS,
        });
        if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
        return receipt;
      } catch (err) {
        throw new Error(describeChainError(err));
      }
    }
  }

  /** Check-and-register runs atomically inside the tx queue, so concurrent callers cannot race. */
  ensureRegistered(shipmentId: Hex, minTemp: number, maxTemp: number): Promise<{ txHash: Hex | null }> {
    return this.enqueue(async () => {
      const s = await this.origin.readContract({
        address: this.monitor,
        abi: shipmentMonitorAbi,
        functionName: "getShipment",
        args: [shipmentId],
      });
      if (s.registered) return { txHash: null };
      const receipt = await this.sendAndWait("registerShipment", [
        shipmentId,
        toCentiCelsius(minTemp),
        toCentiCelsius(maxTemp),
      ]);
      logger.info({ shipmentId, tx: receipt.transactionHash }, "shipment registered on origin chain");
      return { txHash: receipt.transactionHash };
    });
  }

  async reportRisk(p: ReportRiskParams): Promise<OriginEvent> {
    const receipt = await this.write("reportShipmentRisk", [
      p.shipmentId,
      p.eventId,
      RISK_LEVEL_CODE[p.riskLevel],
      p.temperatureC100,
      p.riskScore,
      p.assessmentHash,
    ]);
    const events = parseEventLogs({ abi: shipmentMonitorAbi, eventName: "ShipmentRiskDetected", logs: receipt.logs });
    const ev = events.find((e) => e.args.eventId.toLowerCase() === p.eventId.toLowerCase());
    if (!ev) throw new Error(`ShipmentRiskDetected not found in receipt ${receipt.transactionHash}`);
    return { txHash: receipt.transactionHash, blockNumber: Number(receipt.blockNumber), logIndex: ev.logIndex };
  }

  async isEventProcessed(eventId: Hex) {
    return this.origin.readContract({
      address: this.monitor,
      abi: shipmentMonitorAbi,
      functionName: "processedEvents",
      args: [eventId],
    });
  }

  async findOriginEvent(eventId: Hex, fromBlock?: number): Promise<OriginEvent | null> {
    const latest = await this.origin.getBlockNumber();
    const from = BigInt(fromBlock ?? Number(latest) - 5_000);
    const logs = await this.scan(this.origin, from, latest, (f, t) =>
      this.origin.getContractEvents({
        address: this.monitor,
        abi: shipmentMonitorAbi,
        eventName: "ShipmentRiskDetected",
        args: { eventId },
        fromBlock: f,
        toBlock: t,
      }),
    );
    const l = logs[0];
    return l ? { txHash: l.transactionHash, blockNumber: Number(l.blockNumber), logIndex: l.logIndex } : null;
  }

  async crossChainBlockHeights() {
    const safe = async (c: PublicClient | null) => (c ? Number(await c.getBlockNumber().catch(() => -1n)) : null);
    const [reactive, destination] = await Promise.all([safe(this.reactive), safe(this.destination)]);
    return { reactive: reactive === -1 ? null : reactive, destination: destination === -1 ? null : destination };
  }

  async findReactiveForward(eventId: Hex, fromBlock: number): Promise<CrossChainHit | null> {
    const c = this.reactive;
    if (!c) return null;
    const latest = await c.getBlockNumber();
    const logs = await this.scan(c, BigInt(fromBlock), latest, (f, t) =>
      c.getContractEvents({
        address: this.cfg.COLDCHAIN_REACTIVE_ADDRESS as Address,
        abi: coldChainReactiveAbi,
        eventName: "AlertForwarded",
        args: { eventId },
        fromBlock: f,
        toBlock: t,
      }),
    );
    const l = logs[0];
    return l ? { txHash: l.transactionHash, blockNumber: Number(l.blockNumber) } : null;
  }

  async findDestinationUpdate(eventId: Hex, fromBlock: number): Promise<CrossChainHit | null> {
    const c = this.destination;
    if (!c) return null;
    const latest = await c.getBlockNumber();
    const address = this.cfg.SHIPMENT_REGISTRY_ADDRESS as Address;
    const [updated, duplicate] = await Promise.all([
      this.scan(c, BigInt(fromBlock), latest, (f, t) =>
        c.getContractEvents({ address, abi: shipmentRegistryAbi, eventName: "ShipmentStatusUpdated", args: { eventId }, fromBlock: f, toBlock: t }),
      ),
      this.scan(c, BigInt(fromBlock), latest, (f, t) =>
        c.getContractEvents({ address, abi: shipmentRegistryAbi, eventName: "StaleCallbackRecorded", args: { eventId }, fromBlock: f, toBlock: t }),
      ),
    ]);
    const l = updated[0] ?? duplicate[0];
    return l ? { txHash: l.transactionHash, blockNumber: Number(l.blockNumber) } : null;
  }

  async readDestinationStatus(shipmentId: Hex): Promise<DestinationStatus | null> {
    if (!this.destination) return null;
    const s = await this.destination.readContract({
      address: this.cfg.SHIPMENT_REGISTRY_ADDRESS as Address,
      abi: shipmentRegistryAbi,
      functionName: "getShipmentStatus",
      args: [shipmentId],
    });
    if (s.updateCount === 0) return null;
    return {
      shipmentId: s.shipmentId,
      riskLevel: LEVEL_NAME[s.riskLevel] ?? "NORMAL",
      riskScore: s.riskScore,
      temperatureC100: s.temperatureC100,
      eventId: s.eventId,
      originTimestamp: Number(s.originTimestamp),
      updatedAt: Number(s.updatedAt),
      interventionRequired: s.interventionRequired,
      originTxHash: `0x${s.originTxHash.toString(16).padStart(64, "0")}` as Hex,
      originBlockNumber: Number(s.originBlockNumber),
      updateCount: s.updateCount,
    };
  }

  /** Walk [from, to] in fixed-size chunks to stay inside public-RPC getLogs range limits. */
  private async scan<T>(
    _client: PublicClient,
    from: bigint,
    to: bigint,
    fetch: (from: bigint, to: bigint) => Promise<T[]>,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let start = from < 0n ? 0n : from; start <= to; start += LOG_CHUNK) {
      const end = start + LOG_CHUNK - 1n > to ? to : start + LOG_CHUNK - 1n;
      out.push(...(await fetch(start, end)));
      if (out.length) break;
    }
    return out;
  }
}

export function describeChainError(err: unknown): string {
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName ?? revert.reason ?? "revert";
      return `contract reverted: ${name}${revert.data?.args ? `(${revert.data.args.map(String).join(", ")})` : ""}`;
    }
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : String(err);
}

export function createChainService(cfg: Config): ChainService {
  return cfg.CHAIN_MODE === "onchain" ? new ViemChainService(cfg) : new DisabledChainService(cfg);
}
