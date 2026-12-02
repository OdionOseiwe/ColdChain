import { api } from "../api";
import { Empty, ErrorNote, Icon, RiskBadge, Section, StatTile } from "../components/ui";
import { fmtAgo, fmtTemp, SHIPMENT_TYPE_LABEL } from "../lib/format";
import { navigate, usePoll } from "../lib/hooks";

export function OverviewPage() {
  const ov = usePoll(api.overview, [], 4000);
  const list = usePoll(api.shipments, [], 4000);
  const o = ov.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">Fleet overview</h1>
          <p className="mt-1 text-sm text-ink-2">Live risk status across monitored cold-chain shipments.</p>
        </div>
        <button className="btn-primary" onClick={() => navigate("/demo")}>
          <Icon name="spark" /> Run end-to-end demo
        </button>
      </div>

      <ErrorNote message={ov.error} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatTile label="Total shipments" value={o?.total ?? "—"} hint={o ? `${o.monitoring} monitoring live` : undefined} />
        <StatTile label="Normal" value={o?.normal ?? "—"} tone="NORMAL" icon="check" />
        <StatTile label="Warning" value={o?.warning ?? "—"} tone="WARNING" icon="alert" />
        <StatTile label="Critical" value={o?.critical ?? "—"} tone="CRITICAL" icon="octagon" />
        <StatTile label="Intervention required" value={o?.interventionRequired ?? "—"} tone="INTERVENTION" icon="octagon" hint="critical, or flagged on destination chain" />
      </div>

      <Section
        title="Shipments"
        actions={
          <button className="btn-ghost" onClick={() => navigate("/shipments")}>
            Manage shipments
          </button>
        }
      >
        {!list.data?.length ? (
          <Empty>No shipments yet. Create one, or run the end-to-end demo.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-ink-2">
                <tr>
                  <th className="py-2 pr-4 font-medium">Shipment</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 text-right font-medium">Current temp</th>
                  <th className="py-2 pr-4 font-medium">Range</th>
                  <th className="py-2 pr-4 font-medium">Destination chain</th>
                  <th className="py-2 font-medium">Last assessed</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((s) => {
                  const t = s.lastReading?.temperature;
                  const out = t !== undefined && (t > s.maxTemp || t < s.minTemp);
                  return (
                    <tr key={s._id} className="cursor-pointer border-t border-line hover:bg-surface-2" onClick={() => navigate(`/shipments/${s._id}`)}>
                      <td className="py-3 pr-4">
                        <div className="font-medium text-ink">{s.name}</div>
                        <div className="text-xs text-ink-3">
                          {SHIPMENT_TYPE_LABEL[s.shipmentType]} · <span className="mono">{s.code}</span>
                          {s.monitoring.active && <span className="ml-2 text-good">● live</span>}
                        </div>
                      </td>
                      <td className="py-3 pr-4"><RiskBadge level={s.currentRiskLevel} /></td>
                      <td className={`py-3 pr-4 text-right tabular-nums ${out ? "font-semibold text-crit" : "text-ink"}`}>{fmtTemp(t)}</td>
                      <td className="py-3 pr-4 tabular-nums text-ink-2">{s.minTemp}–{s.maxTemp} °C</td>
                      <td className="py-3 pr-4">
                        {s.destinationStatus?.riskLevel ? (
                          <span className="inline-flex items-center gap-2">
                            <RiskBadge level={s.destinationStatus.riskLevel} />
                            {s.destinationStatus.interventionRequired && <span className="text-xs font-semibold text-crit">intervene</span>}
                          </span>
                        ) : (
                          <span className="text-xs text-ink-3">—</span>
                        )}
                      </td>
                      <td className="py-3 text-xs text-ink-2">{fmtAgo(s.lastAssessmentAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
