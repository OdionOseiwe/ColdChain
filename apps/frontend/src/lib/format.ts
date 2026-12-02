export const fmtTemp = (t: number | null | undefined) => (t === null || t === undefined ? "—" : `${t.toFixed(1)} °C`);
export const fmtPct = (h: number | null | undefined) => (h === null || h === undefined ? "—" : `${h.toFixed(0)} %`);

export function fmtTime(iso: string | number | Date | null | undefined, withDate = false): string {
  if (iso === null || iso === undefined) return "—";
  const d = new Date(iso);
  return withDate
    ? d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function fmtAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export const shortHash = (h: string | null | undefined, n = 6) => (h ? `${h.slice(0, 2 + n)}…${h.slice(-4)}` : "—");

export function explorerTx(explorer: string | null | undefined, hash: string | null | undefined) {
  return explorer && hash ? `${explorer.replace(/\/$/, "")}/tx/${hash}` : null;
}
export function explorerAddress(explorer: string | null | undefined, addr: string | null | undefined) {
  return explorer && addr ? `${explorer.replace(/\/$/, "")}/address/${addr}` : null;
}

export const SHIPMENT_TYPE_LABEL: Record<string, string> = {
  VACCINE: "Vaccine",
  PHARMACEUTICAL: "Pharmaceutical",
  FOOD: "Food",
  AGRICULTURE: "Agriculture",
  LAB_SAMPLE: "Lab sample",
  MEDICAL_SUPPLY: "Medical supply",
  OTHER: "Other",
};

/** Axis tick formatter: HH:MM, or HH:MM:SS when the visible span is under 30 minutes. */
export function timeTick(spanMs: number) {
  return (t: number) => (spanMs < 30 * 60_000 ? fmtTime(t) : fmtTime(t).slice(0, 5));
}
