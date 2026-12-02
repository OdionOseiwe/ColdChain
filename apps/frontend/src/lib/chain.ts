import { createPublicClient, http, type Chain } from "viem";
import { baseSepolia, reactiveTestnet, unichainSepolia } from "viem/chains";
import { shipmentRegistryAbi } from "../abi";
import type { ChainEndpoint, RiskLevel } from "../api";

const KNOWN: Record<number, Chain> = {
  [baseSepolia.id]: baseSepolia,
  [unichainSepolia.id]: unichainSepolia,
  [reactiveTestnet.id]: reactiveTestnet,
};

const LEVELS: RiskLevel[] = ["NORMAL", "WARNING", "CRITICAL"];

export interface RegistryRead {
  riskLevel: RiskLevel;
  riskScore: number;
  temperature: number;
  eventId: string;
  interventionRequired: boolean;
  updatedAt: number;
  updateCount: number;
}

/**
 * Reads ShipmentRegistry on the destination chain directly from the browser with viem, so the
 * dashboard can show destination state independently of the backend's cache. Uses a public RPC
 * (VITE_DESTINATION_RPC_URL, or viem's default for the chain). Read-only; no wallet involved.
 */
export async function readRegistryDirect(dest: ChainEndpoint, shipmentId: `0x${string}`): Promise<RegistryRead | null> {
  if (!dest.configured || !dest.contract) return null;
  const chain = KNOWN[dest.chainId];
  const rpc = (import.meta.env.VITE_DESTINATION_RPC_URL as string | undefined) ?? chain?.rpcUrls.default.http[0];
  if (!rpc) return null;
  const client = createPublicClient({ chain, transport: http(rpc, { timeout: 10_000, retryCount: 1 }) });
  const s = await client.readContract({
    address: dest.contract,
    abi: shipmentRegistryAbi,
    functionName: "getShipmentStatus",
    args: [shipmentId],
  });
  if (s.updateCount === 0) return null;
  return {
    riskLevel: LEVELS[s.riskLevel] ?? "NORMAL",
    riskScore: s.riskScore,
    temperature: s.temperatureC100 / 100,
    eventId: s.eventId,
    interventionRequired: s.interventionRequired,
    updatedAt: Number(s.updatedAt),
    updateCount: s.updateCount,
  };
}
