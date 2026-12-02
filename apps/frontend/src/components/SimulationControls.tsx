import { useState } from "react";
import { api, type Shipment, type SimMode } from "../api";
import { DataBadge, ErrorNote, Section, Spinner } from "./ui";

const MODES: { mode: SimMode; label: string; hint: string }[] = [
  { mode: "normal", label: "Normal", hint: "middle of the range" },
  { mode: "warning", label: "Warning", hint: "near the upper limit" },
  { mode: "critical", label: "Critical", hint: "above the upper limit" },
  { mode: "gradual", label: "Gradual rise", hint: "+0.2–0.4 °C per reading" },
  { mode: "random", label: "Random", hint: "±1 °C beyond limits" },
];

export function SimulationControls({ shipment, onChange }: { shipment: Shipment; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interval, setIntervalSec] = useState(shipment.monitoring.intervalSec || 5);
  const [mode, setMode] = useState<SimMode>(shipment.monitoring.mode || "normal");
  const active = shipment.monitoring.active;

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section title="Simulation controls" subtitle="Generates simulated sensor readings — no hardware required." badge={<DataBadge kind="simulated" />}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label" htmlFor="sim-mode">Monitoring condition</label>
            <select
              id="sim-mode"
              className="input w-44"
              value={mode}
              onChange={(e) => {
                const m = e.target.value as SimMode;
                setMode(m);
                if (active) void run("mode", () => api.setMonitoringMode(shipment._id, m));
              }}
            >
              {MODES.map((m) => (
                <option key={m.mode} value={m.mode}>{m.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="sim-int">Interval (s)</label>
            <input id="sim-int" type="number" min={2} max={300} className="input w-24" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))} disabled={active} />
          </div>
          {active ? (
            <button className="btn-ghost" disabled={!!busy} onClick={() => run("stop", () => api.stopMonitoring(shipment._id))}>
              {busy === "stop" ? <Spinner /> : <span className="h-2 w-2 rounded-sm bg-crit" />} Stop monitoring
            </button>
          ) : (
            <button className="btn-primary" disabled={!!busy} onClick={() => run("start", () => api.startMonitoring(shipment._id, mode, interval))}>
              {busy === "start" ? <Spinner /> : <span className="h-2 w-2 rounded-full bg-white" />} Start monitoring
            </button>
          )}
          {active && (
            <span className="inline-flex items-center gap-1.5 text-xs text-good">
              <span className="h-2 w-2 animate-pulse rounded-full bg-good" /> Live · every {shipment.monitoring.intervalSec}s ({shipment.monitoring.mode})
            </span>
          )}
        </div>

        <div>
          <div className="label">Generate a reading now (then analyse)</div>
          <div className="flex flex-wrap gap-2">
            {MODES.map((m) => (
              <button key={m.mode} className="btn-ghost" title={m.hint} disabled={!!busy} onClick={() => run(m.mode, () => api.simulate(shipment._id, { mode: m.mode, count: 1, analyze: true }))}>
                {busy === m.mode && <Spinner className="h-3 w-3" />} {m.label}
              </button>
            ))}
            <button className="btn-ghost" disabled={!!busy} onClick={() => run("analyze", () => api.analyze(shipment._id))}>
              {busy === "analyze" && <Spinner className="h-3 w-3" />} Analyse now
            </button>
          </div>
        </div>
        <ErrorNote message={error} />
      </div>
    </Section>
  );
}
