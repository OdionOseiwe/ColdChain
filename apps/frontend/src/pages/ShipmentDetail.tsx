import { api } from "../api";
import { AiPanel } from "../components/AiPanel";
import { ChainPanel } from "../components/ChainPanel";
import { RiskHistory } from "../components/RiskHistory";
import { SimulationControls } from "../components/SimulationControls";
import { TemperatureChart } from "../components/TemperatureChart";
import { DataBadge, Empty, ErrorNote, Icon, RiskBadge, Section, Spinner } from "../components/ui";
import { fmtAgo, fmtPct, fmtTemp, SHIPMENT_TYPE_LABEL } from "../lib/format";
import { navigate, usePoll } from "../lib/hooks";

function ConditionIndicator({ level, temp, min, max }: { level: string; temp?: number; min: number; max: number }) {
  const out = temp !== undefined && (temp > max || temp < min);
  const text = out
    ? `Outside the ${min}–${max} °C range`
    : level === "WARNING"
      ? "Within range — elevated risk"
      : level === "NORMAL"
        ? "Within range"
        : "Awaiting assessment";
  return (
    <div className="flex items-center gap-3">
      <RiskBadge level={level as never} size="lg" />
      <span className="text-sm text-ink-2">{text}</span>
    </div>
  );
}

export function ShipmentDetailPage({ id }: { id: string }) {
  const sh = usePoll(() => api.shipment(id), [id], 3000);
  const rd = usePoll(() => api.readings(id, 120), [id], 3000);
  const hist = usePoll(() => api.riskHistory(id, 50), [id], 4000);
  const chain = usePoll(() => api.onchainStatus(id), [id], 6000);

  if (sh.loading && !sh.data) return <Spinner className="h-6 w-6" />;
  if (sh.error && !sh.data) return <ErrorNote message={sh.error} />;
  const s = sh.data!;
  const readings = rd.data ?? [];
  const last = readings.at(-1);
  const anySim = readings.some((r) => r.simulated);
  const refresh = () => {
    void sh.reload();
    void rd.reload();
    void hist.reload();
    void chain.reload();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <button className="mb-2 text-xs text-ink-2 hover:text-ink" onClick={() => navigate("/shipments")}>← Shipments</button>
          <h1 className="text-xl font-semibold text-ink">{s.name}</h1>
          <p className="mt-1 text-sm text-ink-2">
            {SHIPMENT_TYPE_LABEL[s.shipmentType]} · {s.origin || "—"} → {s.destination || "—"} · <span className="mono">{s.code}</span>
          </p>
        </div>
        <ConditionIndicator level={s.currentRiskLevel} temp={last?.temperature} min={s.minTemp} max={s.maxTemp} />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4">
          <div className="text-xs text-ink-2">Current temperature</div>
          <div className={`mt-2 text-3xl font-semibold tabular-nums ${last && (last.temperature > s.maxTemp || last.temperature < s.minTemp) ? "text-crit" : "text-ink"}`}>{fmtTemp(last?.temperature)}</div>
          <div className="mt-1 text-xs text-ink-3">acceptable {s.minTemp}–{s.maxTemp} °C</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-ink-2">Current humidity</div>
          <div className="mt-2 text-3xl font-semibold tabular-nums text-ink">{fmtPct(last?.humidity)}</div>
          <div className="mt-1 text-xs text-ink-3">acceptable {s.minHumidity}–{s.maxHumidity} %</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-ink-2">Risk score</div>
          <div className="mt-2 text-3xl font-semibold tabular-nums text-ink">{s.currentRiskScore ?? "—"}</div>
          <div className="mt-1 text-xs text-ink-3">assessed {fmtAgo(s.lastAssessmentAt)}</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-ink-2">Destination chain status</div>
          <div className="mt-2">
            {s.destinationStatus?.riskLevel ? <RiskBadge level={s.destinationStatus.riskLevel} size="lg" /> : <span className="text-sm text-ink-3">no cross-chain update</span>}
          </div>
          {s.destinationStatus?.interventionRequired && (
            <div className="mt-2 flex items-center gap-1 text-xs font-semibold text-crit"><Icon name="octagon" className="h-3.5 w-3.5" /> Intervention required</div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_400px]">
        <Section
          title="Live monitoring — temperature"
          subtitle={`${readings.length} most recent readings · shaded band = configured range`}
          badge={anySim ? <DataBadge kind="simulated" /> : undefined}
        >
          {readings.length ? <TemperatureChart readings={readings} min={s.minTemp} max={s.maxTemp} /> : <Empty>No readings yet. Use the simulation controls.</Empty>}
          {readings.length > 0 && (
            <div className="mt-4">
              <div className="label">Humidity</div>
              <TemperatureChart readings={readings} min={s.minHumidity} max={s.maxHumidity} field="humidity" unit="%" height={120} />
            </div>
          )}
        </Section>
        <SimulationControls shipment={s} onChange={refresh} />
      </div>

      <AiPanel assessment={hist.data?.[0] ?? s.latestAssessment} />
      <ChainPanel data={chain.data} error={chain.data ? null : chain.error} />
      <RiskHistory history={hist.data ?? []} />
    </div>
  );
}
