/**
 * Deploy ShipmentRegistry to the destination chain (Unichain Sepolia) and point the reactive
 * contract at it. Implements steps 2-4 of the documented order
 * (https://dev.reactive.network/callback-contracts#deployment-order):
 *   2. deploy callback contract with (callback proxy, reactive contract address)
 *   3. set the recipient on the reactive contract through its owner-only setter
 *   4. fund (registry pays for callbacks in the destination chain's native token)
 *
 *   DESTINATION_RPC_URL, DESTINATION_PRIVATE_KEY
 *   COLDCHAIN_REACTIVE_ADDRESS
 *   REACTIVE_RPC_URL, REACTIVE_PRIVATE_KEY        (for setRecipient on Lasna)
 *   DESTINATION_CALLBACK_PROXY_ADDR (optional)    defaults to the documented Unichain Sepolia proxy
 *   DESTINATION_FUNDING_WEI (optional)            defaults to 0.02 ETH
 */
import { parseEther, type Address } from "viem";
import { coldChainReactiveAbi } from "../apps/backend/src/abi/index.js";
import { artifact, clients, explorerFor, need, NETWORKS, saveDeployment } from "./lib.js";

const reactiveAddr = need("COLDCHAIN_REACTIVE_ADDRESS") as Address;
const dest = await clients(need("DESTINATION_RPC_URL"), need("DESTINATION_PRIVATE_KEY"));
const proxy = (process.env.DESTINATION_CALLBACK_PROXY_ADDR ?? NETWORKS.unichainSepolia.callbackProxy) as Address;
const funding = process.env.DESTINATION_FUNDING_WEI ? BigInt(process.env.DESTINATION_FUNDING_WEI) : parseEther("0.02");

if (dest.chainId === NETWORKS.unichainSepolia.chainId && proxy.toLowerCase() !== NETWORKS.unichainSepolia.callbackProxy.toLowerCase()) {
  console.warn(`WARNING: callback proxy ${proxy} differs from the documented Unichain Sepolia proxy`);
}

console.log(`Deploying ShipmentRegistry to chain ${dest.chainId}`);
console.log(`  callback proxy ${proxy}\n  authorised reactive contract ${reactiveAddr}\n  funding ${funding} wei`);
const { abi, bytecode } = artifact("ShipmentRegistry");
const hash = await dest.walletClient.deployContract({ abi, bytecode, args: [proxy, reactiveAddr], value: funding });
const receipt = await dest.publicClient.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deployment failed: ${hash}`);
const registry = receipt.contractAddress;
const dx = explorerFor(dest.chainId);
console.log(`  ShipmentRegistry: ${registry}\n  tx: ${dx ? `${dx}/tx/${hash}` : hash}`);

console.log(`\nSetting recipient on ColdChainReactive (Lasna) → ${registry}`);
const rn = await clients(need("REACTIVE_RPC_URL"), need("REACTIVE_PRIVATE_KEY"));
const setHash = await rn.walletClient.writeContract({
  address: reactiveAddr,
  abi: coldChainReactiveAbi,
  functionName: "setRecipient",
  args: [registry],
});
const setReceipt = await rn.publicClient.waitForTransactionReceipt({ hash: setHash });
if (setReceipt.status !== "success") throw new Error(`setRecipient failed: ${setHash}`);
const onchainRecipient = await rn.publicClient.readContract({ address: reactiveAddr, abi: coldChainReactiveAbi, functionName: "recipient" });
console.log(`  setRecipient tx: ${NETWORKS.lasna.explorer}/tx/${setHash}\n  recipient now: ${onchainRecipient}`);

saveDeployment(process.env.DEPLOYMENT_NAME ?? "testnet", {
  destination: { chainId: dest.chainId, shipmentRegistry: registry, callbackProxy: proxy, deployTx: hash, funding: funding.toString() },
  reactiveRecipient: { recipient: registry, setRecipientTx: setHash },
});
console.log(`\nAdd to .env:\nSHIPMENT_REGISTRY_ADDRESS=${registry}`);
