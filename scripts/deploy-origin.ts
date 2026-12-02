/**
 * Deploy ShipmentMonitor to the origin chain (Base Sepolia, or a local Anvil node for testing).
 *
 *   ORIGIN_RPC_URL, ORIGIN_PRIVATE_KEY      deployer (owner)
 *   REPORTER_PRIVATE_KEY (optional)         backend key authorised to report alerts
 *   DEPLOYMENT_NAME (optional)              defaults to "testnet"
 */
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { artifact, clients, explorerFor, need, saveDeployment } from "./lib.js";

const rpc = need("ORIGIN_RPC_URL");
const { publicClient, walletClient, account, chainId } = await clients(rpc, need("ORIGIN_PRIVATE_KEY"));
const reporter = process.env.REPORTER_PRIVATE_KEY
  ? privateKeyToAccount(process.env.REPORTER_PRIVATE_KEY as Hex).address
  : account.address;

console.log(`Deploying ShipmentMonitor to chain ${chainId} from ${account.address} (reporter ${reporter})`);
const { abi, bytecode } = artifact("ShipmentMonitor");
const hash = await walletClient.deployContract({ abi, bytecode, args: [reporter] });
const receipt = await publicClient.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deployment failed: ${hash}`);

const explorer = explorerFor(chainId);
console.log(`  ShipmentMonitor: ${receipt.contractAddress}`);
console.log(`  tx: ${explorer ? `${explorer}/tx/${hash}` : hash}`);
saveDeployment(process.env.DEPLOYMENT_NAME ?? "testnet", {
  origin: { chainId, shipmentMonitor: receipt.contractAddress, reporter, deployTx: hash, block: Number(receipt.blockNumber) },
});
console.log(`\nAdd to .env:\nSHIPMENT_MONITOR_ADDRESS=${receipt.contractAddress}`);
