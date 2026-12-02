import { useEffect, useState } from "react";
import type { ChainEndpoint, CrossStatus, OnchainStatusResponse } from "../api";
import { readRegistryDirect, type RegistryRead } from "../lib/chain";
import { explorerAddress, fmtTime, shortHash } from "../lib/format";
import { DataBadge, Empty, ErrorNote, Icon, RiskBadge, Section, Spinner, TxLink } from "./ui";

type HopState = "done" | "pending" | "failed" | "off" | "idle";

function hopState(s: CrossStatus | string | undefined): HopState {
  if (s === "DONE" || s === "CONFIRMED") return "done";
  if (s === "PENDING" || s === "SUBMITTED" || s === "QUEUED") return "pending";
  if (s === "TIMEOUT" || s === "FAILED") return "failed";
  if (s === "NOT_CONFIGURED") return "off";
  return "idle";
}

const HOP_TEXT: Record<HopState, string> = {
  done: "Observed on-chain",
  pending: "Waiting for chain…",
  failed: "Not observed",
  off: "Not configured",
  idle: "—",
};

function Hop({ step, title, ep, state, tx, extra }: { step: number; title: string; ep: ChainEndpoint; state: HopState; tx?: string | null; extra?: React.ReactNode }) {
  const tone = state === "done" ? "text-good" : state === "failed" ? "text-crit" : state === "pending" ? "text-warn" : "text-ink-3";
  return (
    <div className="flex-1 rounded-lg border border-line bg-page p-3">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">
          {step}. {title}
        </span>
        <span className={`flex items-center gap-1 text-xs font-medium ${tone}`}>
          {state === "pending" ? <Spinner className="h-3 w-3" /> : <Icon name={state === "done" ? "check" : state === "failed" ? "alert" : "dot"} className="h-3.5 w-3.5" />}
          {HOP_TEXT[state]}
        </span>
      </div>
      <div className="mt-1 text-sm font-medium text-ink">{ep.name}</div>
      <div className="mono mt-0.5 text-ink-3">
        chain {ep.chainId}
        {ep.contract && (
          <>
            {" · "}
            {explorerAddress(ep.explorer, ep.contract) ? (
              <a className="hover:underline" href={explorerAddress(ep.explorer, ep.contract)!} target="_blank" rel="noreferrer">
                {shortHash(ep.contract, 4)}
              </a>
            ) : (
              shortHash(ep.contract, 4)
            )}
          </>
        )}
      </div>
      <div className="mt-2 text-xs">
        <span className="text-ink-2">tx </span>
        <TxLink hash={tx} explorer={ep.explorer} />
      </div>
      {extra}
    </div>
  );
}

export function ChainPanel({ data, error }: { data: OnchainStatusResponse | null; error: string | null }) {
  const [direct, setDirect] = useState<{ value: RegistryRead | null; error: string | null; at: number } | null>(null);
  const dest = data?.chain.destination;
  const shipmentId = data?.shipmentIdBytes32;
  const latestDone = data?.alerts.find((a) => a.onchain.destination?.status === "DONE")?.onchain.destination?.txHash;

  useEffect(() => {
    if (!dest?.configured || !shipmentId) return;
    let cancelled = false;
    readRegistryDirect(dest, shipmentId)
      .then((value) => !cancelled && setDirect({ value, error: null, at: Date.now() }))
      .catch((e) => !cancelled && setDirect({ value: null, error: e instanceof Error ? e.message.split("\n")[0]! : String(e), at: Date.now() }));
    return () => {
      cancelled = true;
    };
  }, [dest?.configured, dest?.contract, shipmentId, latestDone]);

  if (error) return <Section title="Blockchain activity"><ErrorNote message={error} /></Section>;
  if (!data) return <Section title="Blockchain activity"><Spinner /></Section>;

  const c = data.chain;
  const local = c.origin.isLocal;
  const latest = data.alerts[0];
  return (
    <Section
      title="Blockchain activity"
      subtitle="Each hop is marked only after the backend observes the real transaction/log."
      badge={c.mode === "disabled" ? <DataBadge kind="offchain" /> : local ? <DataBadge kind="local" /> : <DataBadge kind="onchain" />}
    >
      {c.mode === "disabled" ? (
        <Empty>
          Chain integration is disabled (<span className="mono">CHAIN_MODE=disabled</span>). Alerts are recorded off-chain only.
        </Empty>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-ink-2">
            <span>
              Shipment id (bytes32): <span className="mono text-ink">{shortHash(data.shipmentIdBytes32, 10)}</span>
            </span>
            <span>
              Registered on origin: <span className="text-ink">{data.registered ? "yes" : "pending"}</span>{" "}
              {data.registerTxHash && <TxLink hash={data.registerTxHash} explorer={c.origin.explorer} />}
            </span>
          </div>

          {latest ? (
            <div className="flex flex-col gap-2 lg:flex-row lg:items-stretch">
              <Hop
                step={1}
                title="Origin · ShipmentRiskDetected"
                ep={c.origin}
                state={hopState(latest.onchain.status)}
                tx={latest.onchain.origin?.txHash}
                extra={
                  <div className="mono mt-1 text-ink-3">
                    event {shortHash(latest.onchain.eventId, 6)}
                    {latest.onchain.origin?.blockNumber ? ` · block ${latest.onchain.origin.blockNumber}` : ""}
                  </div>
                }
              />
              <div className="hidden items-center text-ink-3 lg:flex">→</div>
              <Hop step={2} title="Reactive · react() + callback" ep={c.reactive} state={hopState(latest.onchain.reactive?.status)} tx={latest.onchain.reactive?.txHash} />
              <div className="hidden items-center text-ink-3 lg:flex">→</div>
              <Hop step={3} title="Destination · ShipmentStatusUpdated" ep={c.destination} state={hopState(latest.onchain.destination?.status)} tx={latest.onchain.destination?.txHash} />
            </div>
          ) : (
            <Empty>No on-chain alerts for this shipment yet.</Empty>
          )}
          {latest?.onchain.error && <div className="mt-2"><ErrorNote message={latest.onchain.error} /></div>}

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-line p-3">
              <div className="label">Destination status (via backend)</div>
              {data.destinationStatus ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <RiskBadge level={data.destinationStatus.riskLevel} />
                  <span className="tabular-nums text-ink">score {data.destinationStatus.riskScore}</span>
                  <span className="tabular-nums text-ink">{(data.destinationStatus.temperatureC100 / 100).toFixed(2)} °C</span>
                  {data.destinationStatus.interventionRequired && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-crit">
                      <Icon name="octagon" className="h-3.5 w-3.5" /> Intervention required
                    </span>
                  )}
                </div>
              ) : (
                <div className="text-sm text-ink-2">{data.destinationError ?? (c.destination.configured ? "No update recorded yet." : "Destination not configured.")}</div>
              )}
            </div>
            <div className="rounded-lg border border-line p-3">
              <div className="label">Destination status (read in browser via viem)</div>
              {!c.destination.configured ? (
                <div className="text-sm text-ink-2">Destination not configured.</div>
              ) : !direct ? (
                <Spinner />
              ) : direct.error ? (
                <div className="text-sm text-ink-2">RPC read failed: {direct.error}</div>
              ) : direct.value ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <RiskBadge level={direct.value.riskLevel} />
                  <span className="tabular-nums text-ink">score {direct.value.riskScore}</span>
                  <span className="text-xs text-ink-2">updated {fmtTime(direct.value.updatedAt * 1000, true)}</span>
                  {direct.value.interventionRequired && <span className="text-xs font-semibold text-crit">Intervention required</span>}
                </div>
              ) : (
                <div className="text-sm text-ink-2">Registry has no entry for this shipment yet.</div>
              )}
            </div>
          </div>

          {data.alerts.length > 1 && (
            <details className="mt-4 text-xs">
              <summary className="cursor-pointer text-ink-2">All alerts ({data.alerts.length})</summary>
              <table className="mt-2 w-full text-left">
                <thead className="text-ink-2">
                  <tr>
                    <th className="py-1 pr-2 font-medium">Time</th><th className="py-1 pr-2 font-medium">Level</th>
                    <th className="py-1 pr-2 font-medium">Origin</th><th className="py-1 pr-2 font-medium">Reactive</th><th className="py-1 font-medium">Destination</th>
                  </tr>
                </thead>
                <tbody>
                  {data.alerts.map((a) => (
                    <tr key={a.assessmentId} className="border-t border-line">
                      <td className="py-1 pr-2 text-ink-2">{fmtTime(a.createdAt, true)}</td>
                      <td className="py-1 pr-2"><RiskBadge level={a.riskLevel} /></td>
                      <td className="py-1 pr-2"><TxLink hash={a.onchain.origin?.txHash} explorer={c.origin.explorer} /></td>
                      <td className="py-1 pr-2"><TxLink hash={a.onchain.reactive?.txHash} explorer={c.reactive.explorer} /></td>
                      <td className="py-1"><TxLink hash={a.onchain.destination?.txHash} explorer={c.destination.explorer} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </>
      )}
    </Section>
  );
}
