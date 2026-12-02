import { useState, type FormEvent } from "react";
import { api, type CreateShipmentBody, type Shipment } from "../api";
import { SHIPMENT_TYPE_LABEL } from "../lib/format";
import { ErrorNote, Spinner } from "./ui";

const PRESETS: Record<string, { min: number; max: number }> = {
  VACCINE: { min: 2, max: 8 },
  PHARMACEUTICAL: { min: 15, max: 25 },
  FOOD: { min: 0, max: 4 },
  AGRICULTURE: { min: 1, max: 10 },
  LAB_SAMPLE: { min: -25, max: -15 },
  MEDICAL_SUPPLY: { min: 10, max: 30 },
  OTHER: { min: 2, max: 8 },
};

export function CreateShipmentForm({ onCreated }: { onCreated: (s: Shipment) => void }) {
  const [f, setF] = useState<CreateShipmentBody>({
    name: "",
    shipmentType: "VACCINE",
    origin: "",
    destination: "",
    minTemp: 2,
    maxTemp: 8,
    minHumidity: 20,
    maxHumidity: 80,
    maxExcursionMinutes: 30,
    alertThreshold: "CRITICAL",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof CreateShipmentBody>(k: K, v: CreateShipmentBody[K]) => setF((p) => ({ ...p, [k]: v }));
  const num = (k: keyof CreateShipmentBody) => (e: React.ChangeEvent<HTMLInputElement>) => set(k, Number(e.target.value) as never);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.createShipment(f));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Create shipment">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="name">Shipment name</label>
          <input id="name" className="input" required maxLength={200} value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="Vaccine Shipment 001" />
        </div>
        <div>
          <label className="label" htmlFor="type">Product type</label>
          <select
            id="type"
            className="input"
            value={f.shipmentType}
            onChange={(e) => {
              const t = e.target.value;
              setF((p) => ({ ...p, shipmentType: t, minTemp: PRESETS[t]!.min, maxTemp: PRESETS[t]!.max }));
            }}
          >
            {Object.entries(SHIPMENT_TYPE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="thr">On-chain alert threshold</label>
          <select id="thr" className="input" value={f.alertThreshold} onChange={(e) => set("alertThreshold", e.target.value as "WARNING" | "CRITICAL")}>
            <option value="CRITICAL">Critical only</option>
            <option value="WARNING">Warning and above</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="from">Origin</label>
          <input id="from" className="input" value={f.origin} onChange={(e) => set("origin", e.target.value)} placeholder="Distribution centre" />
        </div>
        <div>
          <label className="label" htmlFor="to">Destination</label>
          <input id="to" className="input" value={f.destination} onChange={(e) => set("destination", e.target.value)} placeholder="Clinic" />
        </div>
        <div>
          <label className="label" htmlFor="min">Min temperature (°C)</label>
          <input id="min" type="number" step="0.1" className="input" value={f.minTemp} onChange={num("minTemp")} />
        </div>
        <div>
          <label className="label" htmlFor="max">Max temperature (°C)</label>
          <input id="max" type="number" step="0.1" className="input" value={f.maxTemp} onChange={num("maxTemp")} />
        </div>
        <div>
          <label className="label" htmlFor="hmin">Min humidity (%)</label>
          <input id="hmin" type="number" className="input" value={f.minHumidity} onChange={num("minHumidity")} />
        </div>
        <div>
          <label className="label" htmlFor="hmax">Max humidity (%)</label>
          <input id="hmax" type="number" className="input" value={f.maxHumidity} onChange={num("maxHumidity")} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="budget">Excursion budget (cumulative minutes outside range before CRITICAL)</label>
          <input id="budget" type="number" min={0} className="input" value={f.maxExcursionMinutes} onChange={num("maxExcursionMinutes")} />
        </div>
      </div>
      <p className="text-xs text-ink-3">
        Ranges are configured per shipment by the operator. Presets are illustrative, not regulatory storage standards.
      </p>
      <ErrorNote message={error} />
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy && <Spinner className="h-3 w-3" />} Create shipment
      </button>
    </form>
  );
}
