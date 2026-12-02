#!/usr/bin/env bash
# Deploy ColdChainReactive to Reactive Network (Lasna testnet).
#
# Follows the official procedure (https://dev.reactive.network/reactive-contracts):
#   forge create --broadcast --rpc-url $REACTIVE_RPC_URL --private-key $REACTIVE_PRIVATE_KEY \
#     --value <lREACT> <path>:<Contract> --constructor-args ...
# The constructor subscribes to ShipmentRiskDetected on the origin chain; the payable constructor
# funds the contract so it can pay for reactive transactions (https://dev.reactive.network/economy).
#
# Required env: REACTIVE_RPC_URL, REACTIVE_PRIVATE_KEY, SHIPMENT_MONITOR_ADDRESS
# Optional env: ORIGIN_CHAIN_ID (84532), DESTINATION_CHAIN_ID (1301), REACTIVE_FUNDING (0.5ether)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a

: "${REACTIVE_RPC_URL:?set REACTIVE_RPC_URL (Lasna: https://lasna-rpc.rnk.dev/)}"
: "${REACTIVE_PRIVATE_KEY:?set REACTIVE_PRIVATE_KEY (funded with lREACT)}"
: "${SHIPMENT_MONITOR_ADDRESS:?deploy the origin contract first (npm -w scripts run deploy:origin)}"
ORIGIN_CHAIN_ID="${ORIGIN_CHAIN_ID:-84532}"
DESTINATION_CHAIN_ID="${DESTINATION_CHAIN_ID:-1301}"
REACTIVE_FUNDING="${REACTIVE_FUNDING:-0.5ether}"

echo "Deploying ColdChainReactive to Lasna"
echo "  origin chain ${ORIGIN_CHAIN_ID} contract ${SHIPMENT_MONITOR_ADDRESS} → destination chain ${DESTINATION_CHAIN_ID}"
cd contracts
OUT=$(forge create --broadcast \
  --rpc-url "$REACTIVE_RPC_URL" \
  --private-key "$REACTIVE_PRIVATE_KEY" \
  --value "$REACTIVE_FUNDING" \
  src/ColdChainReactive.sol:ColdChainReactive \
  --constructor-args "$ORIGIN_CHAIN_ID" "$SHIPMENT_MONITOR_ADDRESS" "$DESTINATION_CHAIN_ID")
echo "$OUT"
ADDR=$(echo "$OUT" | awk '/Deployed to:/ {print $3}')
TX=$(echo "$OUT" | awk '/Transaction hash:/ {print $3}')
[ -n "$ADDR" ] || { echo "could not parse deployed address" >&2; exit 1; }
cd ..

mkdir -p deployments
node -e '
const fs=require("fs");const f="deployments/"+(process.env.DEPLOYMENT_NAME||"testnet")+".json";
const cur=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,"utf8")):{};
cur.reactive={chainId:5318007,coldChainReactive:process.argv[1],deployTx:process.argv[2],funding:process.argv[3]};
cur.updatedAt=new Date().toISOString();fs.writeFileSync(f,JSON.stringify(cur,null,2)+"\n");' "$ADDR" "$TX" "$REACTIVE_FUNDING"

echo
echo "ColdChainReactive: $ADDR"
echo "  https://lasna.reactscan.net/address/$ADDR"
echo
echo "Add to .env:"
echo "COLDCHAIN_REACTIVE_ADDRESS=$ADDR"
echo "Next: npm -w scripts run deploy:destination"
