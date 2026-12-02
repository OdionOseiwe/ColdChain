# Demo script (≈ 2 min 45 s)

Setup before recording: all services running with `CHAIN_MODE=onchain` on testnets, dashboard open on
**Overview**, Lasna and Unichain explorers in two extra tabs.

| Time | Screen | Say / do |
|---|---|---|
| 0:00 | Overview | “Vaccines must stay between 2 and 8 °C. Today an excursion is noticed by a person and re-keyed into other systems. ColdChain AI detects it with AI, records it on-chain, and Reactive Network propagates it to another chain automatically — no relayer, no operator.” |
| 0:20 | Sidebar | Point at the system panel: backend, AI engine (LLM active), Base Sepolia → Lasna → Unichain Sepolia. “All sensor data is simulated — the badges say so. Blockchain data is real testnet data.” |
| 0:30 | Click **Run end-to-end demo → Start demo** | Steps tick: shipment “Vaccine Shipment 001”, 2–8 °C, six normal readings. “The AI sees normal conditions: NORMAL.” |
| 0:45 | Demo steps | “Now 7.5 then 9.2 °C. The AI gets the whole history, the configured limits, and computed trend and excursion features. It returns CRITICAL with an explanation.” |
| 1:00 | **Open shipment** | Chart: red markers above the shaded 2–8 band. AI panel: *AI assessment* badge, score, reasoning about the rate of rise, recommended action. “The AI can escalate, but deterministic rules set a floor it cannot go below. Its output is schema-validated, and it never touches keys or contracts.” |
| 1:30 | Blockchain activity | Hop 1 turns green: Base Sepolia tx → click through to BaseScan, show `ShipmentRiskDetected`. |
| 1:45 | Hop 2 | “Reactive Network picked up the event. Our reactive contract’s react() validated it, de-duplicated it, and requested a callback.” Click the Lasna tx (`AlertForwarded`). |
| 2:05 | Hop 3 | Destination tx on Uniscan: `ShipmentStatusUpdated`, accepted only from the Reactive callback proxy **and** our reactive contract. |
| 2:20 | Destination status cards | “Status read directly from Unichain in the browser with viem: CRITICAL, intervention required. Logistics and QA systems on that chain can act on it.” |
| 2:35 | Close | “Who benefits: distributors, clinics, food and lab logistics — anyone who needs a tamper-evident, cross-system excursion record. Decision support on simulated data, not a certified medical safety system.” |

Fallback if a testnet is slow: the tracker keeps the hop at *Waiting for chain…*. Never claim success
until the tx link appears. The `npm run demo` CLI prints the same evidence and re-verifies every hash
directly over RPC.
