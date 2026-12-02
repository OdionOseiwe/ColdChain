# Architecture

ColdChain AI turns simulated cold-chain sensor data into a validated risk assessment, records
qualifying alerts on an origin chain, and relies on **Reactive Network** to carry the alert to a
destination chain without any off-chain relayer.

```
 Sensor simulator ──► Backend (Express/Mongo) ──► AI engine (FastAPI + LLM)
   (simulated)            │  ▲                         │ features + deterministic rules
                          │  └── validated assessment ◄┘ + LLM analysis + guardrails
                          │
                          │ reportShipmentRisk()  (only if level ≥ alert threshold)
                          ▼
             ShipmentMonitor.sol ── Base Sepolia (84532)
                          │ emits ShipmentRiskDetected (LOG4)
                          ▼
             ColdChainReactive.sol ── Reactive Lasna (5318007)
                          │ subscribed via SYSTEM.subscribe(); react() validates, de-dups,
                          │ SYSTEM.requestCallbackV_1_0(...)
                          ▼
             Callback proxy 0x775c…66C1 ── Unichain Sepolia (1301)
                          │ calls updateShipmentStatus(reactiveAddr, …)
                          ▼
             ShipmentRegistry.sol ── emits ShipmentStatusUpdated
                          ▲
 Dashboard (React/Vite) ──┘ reads via backend tracker AND directly via viem
```

## Components

| Component | Path | Responsibility |
|---|---|---|
| Sensor simulator | `apps/backend/src/services/simulator.ts` | normal / warning / critical / gradual / random readings within configurable ranges; every generated reading stored with `simulated: true` |
| AI engine | `services/ai-engine` | trend & duration features, deterministic rules (safety floor + fallback), LLM call through a provider abstraction, strict schema validation, guardrails, grounding check |
| Backend | `apps/backend` | shipments, sensor history (MongoDB), calls AI engine, re-validates its response, applies alert policy & cooldown, submits to Base Sepolia, tracks the alert across all three chains |
| Origin contract | `contracts/src/ShipmentMonitor.sol` | shipment registry + config, reporter ACL, duplicate-`eventId` protection, emits `ShipmentRiskDetected` |
| Reactive contract | `contracts/src/ColdChainReactive.sol` | subscribes to the origin event, validates, de-duplicates, requests the destination callback, emits `AlertForwarded` |
| Destination contract | `contracts/src/ShipmentRegistry.sol` | authenticated callback receiver, stores status, sticky `interventionRequired`, duplicate/stale protection |
| Dashboard | `apps/frontend` | overview KPIs, shipment management, live charts, AI panel, blockchain evidence with explorer links, simulation controls, guided demo |

## Reactive Network integration (verified against official sources)

Implementation follows the current docs (`Reactive-Network/documentation`, `docs/docs/*.mdx`) and the
`reactive-lib-omni` library they reference (vendored as a git submodule in `contracts/lib/`):

* **Imports** — `@reactive/src/base/AbstractReactive.sol`, `@reactive/src/base/AbstractCallback.sol`,
  `@reactive/src/interfaces/{ISystemContract,IReactive,IPayable}.sol`.
* **Subscription** — `SYSTEM.subscribe(84532, ShipmentMonitor, topic0, REACTIVE_IGNORE×3)` in the
  constructor; `SYSTEM` is `0x8888888888888888888888888888888888888888`.
* **react()** — guarded by `onlySystem`. Filters by chain, emitter, `topic0`, `opCode == 4` and data
  length. Non-matching logs return without reverting (reverts are still billed per the economy docs).
* **Callback** — `SYSTEM.requestCallbackV_1_0({chainId: 1301, recipient, gasLimit: 600_000, payload})`.
  The payload's first argument is an `address(0)` placeholder that the network overwrites with the
  requesting reactive contract's address. Gas limit is above the documented 100,000 minimum.
* **Authentication on the destination** — `onlyServiceProvider` (msg.sender == Unichain Sepolia callback
  proxy `0x775c9B990ADe401060B78D0e98684eEf8d2466C1`) **and** `onlyCallbackSender(reactive_)` (injected
  address == the `ColdChainReactive` fixed immutably at deployment). Both are required; tests prove a
  direct call and an impostor reactive contract are both rejected.
* **Deployment order** — reactive → destination(proxy, reactive) → `setRecipient` → fund both
  (reactive pays in lREACT, the registry pays for callbacks in Unichain Sepolia ETH).

> Note: the older `reactive-lib` (with `vmOnly`, `service`, `0x…fffFfF` and RVM-ID injection) is
> legacy; this project deliberately uses the current omni API.

## On-chain data model

| Field | Type | Notes |
|---|---|---|
| shipmentId | `bytes32` | `keccak256("coldchain:shipment:" + code)` |
| eventId | `bytes32` | `keccak256("coldchain:assessment:" + mongoAssessmentId)` — unique, links on-chain to off-chain |
| riskLevel | `uint8` | 0 NORMAL, 1 WARNING, 2 CRITICAL (NORMAL is never reported) |
| temperature | `int32` | centi-°C (9.2 °C → 920) |
| riskScore | `uint8` | 0–100 |
| assessmentHash | `bytes32` | keccak256 of the off-chain assessment JSON — commits to the AI explanation without storing it |

`ShipmentRiskDetected(bytes32 indexed shipmentId, bytes32 indexed eventId, uint8 indexed riskLevel, int32 temperatureC100, uint8 riskScore, uint64 timestamp, bytes32 assessmentHash)`

## AI design: what the LLM does and does not do

1. **Features (deterministic)** — slope °C/h, trend direction, consecutive rises, projected minutes to
   breach, current excursion duration, cumulative excursion vs. per-shipment budget, peak deviation.
2. **Rules (deterministic)** — CRITICAL if out of range or excursion budget spent; WARNING if within the
   margin of a limit, projected breach < 60 min, prior excursion, or humidity out of range.
3. **LLM** (Claude by default, `claude-opus-5-5`, JSON-schema structured output) receives limits, raw
   readings, features, the rule result and previous assessments; returns
   `{riskLevel, riskScore, reason, recommendedAction, requiresOnChainAlert}`.
4. **Validation** — strict Pydantic (`extra="forbid"`, no type coercion). Any invalid output → labelled
   deterministic fallback. The schema has no fields for readings or limits, so the model cannot inject
   or change them.
5. **Guardrails** — the final level is never below the deterministic floor; score is clamped to the
   level's band; `requiresOnChainAlert` is recomputed from policy (the AI value is advisory only).
6. **Grounding check** — any °C figure in the AI text that does not match an input value, a computed
   feature, or a difference between inputs is flagged in `groundingWarnings`.
7. **Backend re-validation** — the backend re-validates the engine response with Zod, applies its own
   out-of-range → CRITICAL floor, and uses a clearly labelled threshold fallback if the engine is down.

The AI never holds keys, never submits transactions and cannot alter contract permissions; the
reporter key lives only in the backend, and contract ACLs are owner-managed.

## Reliability

* Alerts submit in the background; writes are simulated first (decoded revert reasons), serialised
  through one queue (no nonce races), and receipts are checked for the expected event.
* Idempotent retry: on error the backend checks `processedEvents(eventId)` before marking FAILED; FAILED
  alerts retry up to 3×.
* The tracker marks Reactive / destination hops `DONE` **only** after observing `AlertForwarded` on
  Lasna and `ShipmentStatusUpdated` on Unichain Sepolia (chunked `eth_getLogs`), otherwise `PENDING` →
  `TIMEOUT`. Nothing is inferred or faked.
* Cooldown (default 300 s) prevents repeat alerts for the same or lower level during continuous monitoring.
* Rate limiting, Helmet, CORS allow-list, body size limits, Zod validation on every route.
