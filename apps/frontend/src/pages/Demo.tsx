import { useEffect, useState } from "react";
import { api, type ChainInfo, type DemoRun, type DemoStep } from "../api";
import { DataBadge, ErrorNote, Icon, Section, Spinner, TxLink } from "../components/ui";
import { fmtTime } from "../lib/format";
import { navigate, usePoll } from "../lib/hooks";

const HOP_KEYS: Record<string, keyof Pick<ChainInfo, "origin" | "reactive" | "destination">> = {
  origin: "origin",
  reactive: "reactive",
  destination: "destination",
};

function StepRow({ step, chain }: { step: DemoStep; chain: ChainInfo | null }) {
  const icon =
    step.status === "done" ? (
      <Icon name="check" className="h-4 w-4 text-good" />
    ) : step.status === "failed" ? (
      <Icon name="alert" className="h-4 w-4 text-crit" />
    ) : step.status === "running" || step.status === "waiting" ? (
      <Spinner />
    ) : step.status === "skipped" ? (
      <Icon name="dot" className="h-4 w-4 text-ink-3" />
    ) : (
      <span className="h-4 w-4 rounded-full border border-line" />
    );
  const hop = HOP_KEYS[step.key];
  const tx = step.data?.txHash as string | undefined;
  return (
    <li className="flex gap-3 border-t border-line py-3 first:border-t-0">
      <div className="mt-0.5 flex w-5 justify-center">{icon}</div>
      <div className="flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`text-sm font-medium ${step.status === "pending" ? "text-ink-3" : "text-ink"}`}>{step.title}</span>
          {hop && step.status !== "skipped" && <DataBadge kind={chain?.origin.isLocal ? "local" : "onchain"} />}
          {["normal", "excursion"].includes(step.key) && <DataBadge kind="simulated" />}
          <span className="mono text-ink-3">{step.status}</span>
        </div>
        {step.detail && !tx && <div className="mt-1 text-xs text-ink-2">{step.detail}</div>}
        {tx && hop && chain && (
          <div className="mt-1 text-xs">
            <span className="text-ink-2">{chain[hop].name} tx </span>
            <TxLink hash={tx} explorer={chain[hop].explorer} />
          </div>
        )}
      </div>
    </li>
  );
}

export function DemoPage() {
  const [run, setRun] = useState<DemoRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cfg = usePoll(api.config, []);
  const chain = cfg.data?.chain ?? null;

  useEffect(() => {
    api.latestDemo().then((r) => r && setRun(r)).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!run || run.status !== "running") return;
    const t = setInterval(() => {
      api.demo(run.id).then(setRun).catch((e) => setError(String(e)));
    }, 1500);
    return () => clearInterval(t);
  }, [run?.id, run?.status]);

  async function start() {
    setError(null);
    try {
      setRun(await api.runDemo());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-ink">End-to-end demonstration</h1>
        <p className="mt-1 max-w-3xl text-sm text-ink-2">
          Sensor data → AI risk analysis → origin-chain event → Reactive Network → destination-chain callback. Sensor readings are
          simulated; every on-chain step is only marked complete once the real transaction or log has been observed.
        </p>
      </div>

      <Section
        title="Scenario: Vaccine Shipment 001 (2 °C – 8 °C)"
        subtitle={chain ? `Mode: ${chain.mode === "onchain" ? `${chain.origin.name} → ${chain.reactive.configured ? chain.reactive.name : `${chain.reactive.name} (not configured)`} → ${chain.destination.configured ? chain.destination.name : `${chain.destination.name} (not configured)`}` : "off-chain only (CHAIN_MODE=disabled)"}` : undefined}
        badge={chain?.mode === "disabled" ? <DataBadge kind="offchain" /> : chain?.origin.isLocal ? <DataBadge kind="local" /> : chain ? <DataBadge kind="onchain" /> : undefined}
        actions={
          <div className="flex gap-2">
            {run?.shipmentId && (
              <button className="btn-ghost" onClick={() => navigate(`/shipments/${run.shipmentId}`)}>Open shipment</button>
            )}
            <button className="btn-primary" onClick={start} disabled={run?.status === "running"}>
              {run?.status === "running" ? <Spinner className="h-3 w-3" /> : <Icon name="spark" />} {run ? "Run again" : "Start demo"}
            </button>
          </div>
        }
      >
        <ErrorNote message={error} />
        {run ? (
          <>
            <div className="mb-2 text-xs text-ink-2">
              Run <span className="mono">{run.id.slice(0, 8)}</span> · started {fmtTime(run.startedAt)} ·{" "}
              <span className={run.status === "completed" ? "text-good" : run.status === "failed" ? "text-crit" : "text-warn"}>{run.status}</span>
            </div>
            <ol>
              {run.steps.map((s) => (
                <StepRow key={s.key} step={s} chain={chain} />
              ))}
            </ol>
          </>
        ) : (
          <div className="py-6 text-sm text-ink-2">Press “Start demo” to run the scenario.</div>
        )}
      </Section>
    </div>
  );
}
