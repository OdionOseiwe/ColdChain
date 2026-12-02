# Deployment

## 0. Prerequisites

* Node ≥ 20, Python ≥ 3.11, Foundry (`forge`, `cast`), MongoDB 7 (or `docker run -d -p 27017:27017 mongo:7`)
* Three funded testnet keys (one key can play several roles, but see the note on roles below):

| Role | Chain | Needs | How to get it |
|---|---|---|---|
| `ORIGIN_PRIVATE_KEY` | Base Sepolia | ~0.01 ETH | any Base Sepolia faucet |
| `REPORTER_PRIVATE_KEY` | Base Sepolia | ~0.01 ETH | backend hot key; may equal the origin key |
| `REACTIVE_PRIVATE_KEY` | Lasna | ≥ 1 lREACT | send SepETH to the Reactive faucet: Base Sepolia `0x2afaFD298b23b62760711756088F75B7409f5967` or Ethereum Sepolia `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` (1 ETH → 100 lREACT, **max 5 ETH per tx**) |
| `DESTINATION_PRIVATE_KEY` | Unichain Sepolia | ~0.05 ETH | Unichain Sepolia faucet / bridge |

```bash
cast send 0x2afaFD298b23b62760711756088F75B7409f5967 --rpc-url $ORIGIN_RPC_URL --private-key $REACTIVE_PRIVATE_KEY "request(address)" $(cast wallet address $REACTIVE_PRIVATE_KEY) --value 0.02ether
```

## 1. Install & build

```bash
git submodule update --init --recursive
npm install
(cd services/ai-engine && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-dev.txt)
npm run build:contracts && npm run abis
cp .env.example .env   # fill in keys
```

## 2. Deploy (order matters — documented Reactive order)

```bash
npm -w scripts run deploy:origin          # ShipmentMonitor → Base Sepolia; copy SHIPMENT_MONITOR_ADDRESS into .env
./scripts/deploy-reactive.sh              # ColdChainReactive → Lasna (subscribes + funded with REACTIVE_FUNDING); copy COLDCHAIN_REACTIVE_ADDRESS
npm -w scripts run deploy:destination     # ShipmentRegistry → Unichain Sepolia (proxy + reactive addr, funded) and setRecipient on Lasna
```

Each step appends to `deployments/testnet.json`.

## 3. Verify the wiring before the demo

```bash
# Reactive contract is funded and has no debt
cast balance $COLDCHAIN_REACTIVE_ADDRESS --rpc-url $REACTIVE_RPC_URL
cast call 0x8888888888888888888888888888888888888888 "debt(address)" $COLDCHAIN_REACTIVE_ADDRESS --rpc-url $REACTIVE_RPC_URL | cast to-dec
cast call $COLDCHAIN_REACTIVE_ADDRESS "recipient()(address)" --rpc-url $REACTIVE_RPC_URL     # == SHIPMENT_REGISTRY_ADDRESS
# Registry is funded, trusts the right proxy + reactive contract, and has no proxy debt
cast call $SHIPMENT_REGISTRY_ADDRESS "callbackProxy()(address)" --rpc-url $DESTINATION_RPC_URL
cast call $SHIPMENT_REGISTRY_ADDRESS "authorizedReactiveContract()(address)" --rpc-url $DESTINATION_RPC_URL
cast call $DESTINATION_CALLBACK_PROXY_ADDR "debt(address)" $SHIPMENT_REGISTRY_ADDRESS --rpc-url $DESTINATION_RPC_URL | cast to-dec
```

If either contract goes into debt it stops receiving reactive transactions / callbacks. Top up with
`depositTo(address)` on the system contract (Lasna) or the callback proxy (Unichain), or send funds and
call `coverDebt()` on the contract (both contracts expose it).

## 4. Run

```bash
docker run -d --name coldchain-mongo -p 27017:27017 mongo:7
npm run dev:ai          # :8001
# set CHAIN_MODE=onchain in .env
npm run dev:backend     # :4000
npm run dev:frontend    # :5173
npm run demo            # scripted end-to-end run + independent RPC verification
```

## Local chain (no testnet funds)

For development, the origin hop can run against Anvil. The dashboard labels this
**LOCAL CHAIN SIMULATION**, and the Reactive/destination hops show *Not configured*. They are never
simulated as successful.

```bash
anvil --block-time 1 &
ORIGIN_RPC_URL=http://127.0.0.1:8545 ORIGIN_PRIVATE_KEY=<anvil key 0> REPORTER_PRIVATE_KEY=<anvil key 1> \
  DEPLOYMENT_NAME=local npm -w scripts run deploy:origin
# backend: CHAIN_MODE=onchain ORIGIN_RPC_URL=http://127.0.0.1:8545 ORIGIN_CHAIN_ID=31337 ...
```

## Deployed addresses & transaction evidence

| Item | Value |
|---|---|
| ShipmentMonitor (Base Sepolia) | _pending testnet deployment_ |
| ColdChainReactive (Lasna) | _pending_ |
| ShipmentRegistry (Unichain Sepolia) | _pending_ |
| Demo origin tx | _pending_ |
| Demo reactive tx | _pending_ |
| Demo destination callback tx | _pending_ |

`npm run demo` writes these hashes to `deployments/demo-run-*.json`; copy them here after a live run.
