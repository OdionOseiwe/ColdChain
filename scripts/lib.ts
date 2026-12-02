import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil, baseSepolia, reactiveTestnet, unichainSepolia } from "viem/chains";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Values verified against https://dev.reactive.network/origins-and-destinations (testnet table). */
export const NETWORKS = {
  baseSepolia: { chainId: 84532, explorer: "https://sepolia.basescan.org" },
  unichainSepolia: {
    chainId: 1301,
    explorer: "https://sepolia.uniscan.xyz",
    callbackProxy: "0x775c9B990ADe401060B78D0e98684eEf8d2466C1" as Address,
  },
  lasna: { chainId: 5318007, explorer: "https://lasna.reactscan.net", systemContract: "0x8888888888888888888888888888888888888888" as Address },
} as const;

const KNOWN: Record<number, Chain> = {
  [baseSepolia.id]: baseSepolia,
  [unichainSepolia.id]: unichainSepolia,
  [reactiveTestnet.id]: reactiveTestnet,
  [anvil.id]: anvil,
};

export function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing required environment variable ${name} (see .env.example)`);
    process.exit(1);
  }
  return v;
}

export async function clients(rpcUrl: string, privateKey: string) {
  const probe = createPublicClient({ transport: http(rpcUrl) });
  const chainId = await probe.getChainId();
  const chain =
    KNOWN[chainId] ??
    defineChain({ id: chainId, name: `Chain ${chainId}`, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
  const account = privateKeyToAccount(privateKey as Hex);
  const transport = http(rpcUrl, { retryCount: 3, timeout: 30_000 });
  return {
    chain,
    chainId,
    account,
    publicClient: createPublicClient({ chain, transport }),
    walletClient: createWalletClient({ chain, account, transport }),
  };
}

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const p = join(ROOT, "contracts/out", `${name}.sol`, `${name}.json`);
  if (!existsSync(p)) {
    console.error(`Artifact ${p} not found. Run: npm run build:contracts`);
    process.exit(1);
  }
  const j = JSON.parse(readFileSync(p, "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

const DEPLOYMENTS = join(ROOT, "deployments");

export function saveDeployment(network: string, patch: Record<string, unknown>) {
  mkdirSync(DEPLOYMENTS, { recursive: true });
  const file = join(DEPLOYMENTS, `${network}.json`);
  const cur = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  console.log(`  saved → deployments/${network}.json`);
  return next;
}

export function explorerFor(chainId: number): string | null {
  return KNOWN[chainId]?.blockExplorers?.default.url ?? null;
}
