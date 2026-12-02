# ColdChain AI

**AI-powered cold-chain monitoring with a Reactive Network cross-chain response.**

Temperature-sensitive shipments (vaccines, pharmaceuticals, food, lab samples) are ruined by
temperature excursions, and the response often depends on someone noticing an alert and updating
another system. ColdChain AI analyses sensor history with an LLM and deterministic safeguards, then
records qualifying alerts on **Base Sepolia**. A **Reactive Network** contract on **Lasna** reacts to
that event and calls back a registry on **Unichain Sepolia**. The cross-chain status update needs no
relayer and no operator.

```
Sensor data → AI risk analysis → Base Sepolia event → Reactive Network react() → Unichain Sepolia callback → dashboard
```

> Hackathon demonstration using testnets and **simulated** sensor data. Not a certified medical,
> pharmaceutical or regulatory safety system.

![Shipment detail](docs/screenshots/shipment.png)

## Repository

| Path | What |
|---|---|
| `contracts/` | Foundry: `ShipmentMonitor` (origin), `ColdChainReactive` (Reactive), `ShipmentRegistry` (destination), tests |
| `services/ai-engine/` | FastAPI risk engine: features, deterministic rules, LLM provider abstraction (Anthropic / OpenAI-compatible / none), strict validation, guardrails |
| `apps/backend/` | Express + MongoDB + Zod + viem: shipments, readings, simulator, analysis, alert submission, cross-chain tracker, demo runner |
| `apps/frontend/` | React + Vite + Tailwind + Recharts + viem dashboard |
| `scripts/` | `deploy-origin.ts`, `deploy-reactive.sh`, `deploy-destination.ts`, `demo.ts`, `export-abis.mjs` |
| `docs/` | [ARCHITECTURE](docs/ARCHITECTURE.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) · [DEMO](docs/DEMO.md) |

## Quick start (local, no testnet funds)

```bash
git submodule update --init --recursive && npm install
(cd services/ai-engine && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-dev.txt)
npm run build:contracts && npm run abis
cp .env.example .env                 # CHAIN_MODE=disabled works with no keys; add ANTHROPIC_API_KEY for the LLM path
docker run -d -p 27017:27017 mongo:7
npm run dev:ai & npm run dev:backend & npm run dev:frontend
open http://localhost:5173           # → "End-to-end demo"
```

Testnet deployment and the full cross-chain run are covered in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Tests

```bash
npm test                                         # contracts + AI engine + backend + frontend
ANVIL_RPC_URL=http://127.0.0.1:8545 npm run test:backend   # + real-chain integration tests against Anvil
```

| Suite | Count | Covers |
|---|---|---|
| Foundry | 25 | registration, ACLs, duplicate events, event encoding (LOG4/topic0), `react()` filtering, de-dup, threshold, callback payload, destination auth (direct call + impostor reactive contract rejected), stale/duplicate callbacks, debt settlement, fuzz |
| pytest | 39 | 4.5 / 7.5 / 9.2 °C scenarios, gradual trend, excursion budget, humidity, configurable limits, AI guardrails, invalid/hostile LLM output, provider failure, request shape for Claude, API auth |
| Vitest backend | 28 | all API routes, validation, alert pipeline, tracker state machine, cooldown, retries, AI-down fallback, demo, rate limiting; 4 of them against a real Anvil node |
| Vitest frontend | 7 | status labels, AI vs fallback labelling, explorer links, honest hop states, form validation |

## Verification status

| Stage | Status |
|---|---|
| Contracts compile + unit tests | ✅ passing |
| AI engine (deterministic + guardrails + schema) | ✅ passing; LLM call verified with a mocked SDK client |
| Live LLM call | ⏳ needs `ANTHROPIC_API_KEY` (falls back, clearly labelled, without it) |
| Sensor → AI → backend → origin contract | ✅ verified end-to-end against a local Anvil chain (real transactions, receipts independently re-checked) |
| Base Sepolia → Reactive Lasna → Unichain Sepolia | ⏳ scripts ready; needs funded testnet keys (see DEPLOYMENT.md). Not simulated. |
