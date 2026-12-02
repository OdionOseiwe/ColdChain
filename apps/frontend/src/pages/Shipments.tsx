import { api } from "../api";
import { CreateShipmentForm } from "../components/CreateShipmentForm";
import { Empty, RiskBadge, Section } from "../components/ui";
import { fmtTemp, SHIPMENT_TYPE_LABEL } from "../lib/format";
import { navigate, usePoll } from "../lib/hooks";

export function ShipmentsPage() {
  const list = usePoll(api.shipments, [], 5000);
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_420px]">
      <Section title="All shipments" subtitle="Select a shipment to monitor it live.">
        {!list.data?.length ? (
          <Empty>No shipments yet.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.map((s) => (
              <li key={s._id}>
                <button className="flex w-full items-center justify-between gap-4 py-3 text-left hover:bg-surface-2" onClick={() => navigate(`/shipments/${s._id}`)}>
                  <div>
                    <div className="font-medium text-ink">{s.name}</div>
                    <div className="text-xs text-ink-3">
                      {SHIPMENT_TYPE_LABEL[s.shipmentType]} · {s.minTemp}–{s.maxTemp} °C · {s.origin || "—"} → {s.destination || "—"}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="tabular-nums text-sm text-ink">{fmtTemp(s.lastReading?.temperature)}</span>
                    <RiskBadge level={s.currentRiskLevel} />
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Create shipment" subtitle="Configure the acceptable temperature and humidity ranges.">
        <CreateShipmentForm onCreated={(s) => navigate(`/shipments/${s._id}`)} />
      </Section>
    </div>
  );
}
