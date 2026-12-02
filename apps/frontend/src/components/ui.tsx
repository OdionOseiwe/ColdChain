import type { ReactNode } from "react";
import type { RiskLevel } from "../api";
import { explorerTx, shortHash } from "../lib/format";

// ------------------------------------------------------------------ icons (inline, no deps)

const I = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 8v5m0 3.5h.01M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  octagon: "M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9zM12 8v5m0 3h.01",
  dot: "M12 12h.01",
  ext: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  chain: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  flask: "M9 3h6M10 3v6L4.5 19A1.5 1.5 0 0 0 5.8 21h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3",
};
export function Icon({ name, className = "h-4 w-4" }: { name: keyof typeof I; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={I[name]} />
    </svg>
  );
}

// ------------------------------------------------------------------ risk status (icon + label, never colour alone)

const RISK_STYLE: Record<RiskLevel | "UNKNOWN", { cls: string; icon: keyof typeof I; label: string }> = {
  NORMAL: { cls: "text-good border-good/40 bg-good/10", icon: "check", label: "Normal" },
  WARNING: { cls: "text-warn border-warn/40 bg-warn/10", icon: "alert", label: "Warning" },
  CRITICAL: { cls: "text-crit border-crit/50 bg-crit/10", icon: "octagon", label: "Critical" },
  UNKNOWN: { cls: "text-ink-2 border-line bg-surface-2", icon: "dot", label: "No assessment" },
};

export function RiskBadge({ level, size = "sm" }: { level: RiskLevel | "UNKNOWN" | null | undefined; size?: "sm" | "lg" }) {
  const s = RISK_STYLE[level ?? "UNKNOWN"];
  const sz = size === "lg" ? "px-3 py-1.5 text-sm" : "px-2 py-0.5 text-xs";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border font-semibold ${sz} ${s.cls}`}>
      <Icon name={s.icon} className={size === "lg" ? "h-4 w-4" : "h-3.5 w-3.5"} />
      {s.label}
    </span>
  );
}

export const riskColor = (level: RiskLevel | "UNKNOWN" | null | undefined) =>
  level === "CRITICAL" ? "#dc3c3d" : level === "WARNING" ? "#fbb315" : level === "NORMAL" ? "#0aac23" : "#6f7072";

/** Distinguishes AI output from deterministic fallbacks everywhere an assessment is shown. */
export function SourceBadge({ source, engine }: { source: "AI" | "DETERMINISTIC_FALLBACK"; engine?: string }) {
  return source === "AI" ? (
    <span className="inline-flex items-center gap-1 rounded-md border border-series/40 bg-series/10 px-2 py-0.5 text-xs font-medium text-[#84b9f3]">
      <Icon name="spark" className="h-3.5 w-3.5" /> AI assessment
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-2">
      <Icon name="gear" className="h-3.5 w-3.5" />
      {engine === "backend-threshold" ? "Threshold fallback (AI offline)" : "Deterministic fallback"}
    </span>
  );
}

/** Provenance labels: simulated sensor data vs. real on-chain data vs. local chain simulation. */
export function DataBadge({ kind }: { kind: "simulated" | "onchain" | "local" | "offchain" }) {
  const map = {
    simulated: ["SIMULATED DATA", "border-[#9887ef]/40 bg-[#9887ef]/10 text-[#b9adf4]", "flask"],
    onchain: ["ON-CHAIN DATA", "border-[#00a888]/40 bg-[#00a888]/10 text-[#4fd1b4]", "chain"],
    local: ["LOCAL CHAIN SIMULATION", "border-serious/40 bg-serious/10 text-serious", "flask"],
    offchain: ["OFF-CHAIN ONLY", "border-line bg-surface-2 text-ink-2", "dot"],
  } as const;
  const [label, cls, icon] = map[kind];
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold tracking-wider ${cls}`}>
      <Icon name={icon} className="h-3 w-3" />
      {label}
    </span>
  );
}

// ------------------------------------------------------------------ layout primitives

export function Section({ title, subtitle, actions, children, badge }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode; badge?: ReactNode }) {
  return (
    <section className="card p-5">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-ink">{title}</h2>
            {badge}
          </div>
          {subtitle && <p className="mt-0.5 text-xs text-ink-2">{subtitle}</p>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function StatTile({ label, value, tone, icon, hint }: { label: string; value: ReactNode; tone?: RiskLevel | "INTERVENTION"; icon?: keyof typeof I; hint?: string }) {
  const color =
    tone === "CRITICAL" || tone === "INTERVENTION" ? "text-crit" : tone === "WARNING" ? "text-warn" : tone === "NORMAL" ? "text-good" : "text-ink-2";
  return (
    <div className="card p-4">
      <div className={`flex items-center gap-1.5 text-xs font-medium ${color}`}>
        {icon && <Icon name={icon} className="h-3.5 w-3.5" />}
        <span className="text-ink-2">{label}</span>
      </div>
      <div className="mt-2 text-3xl font-semibold tabular-nums text-ink">{value}</div>
      {hint && <div className="mt-1 text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

export function TxLink({ hash, explorer, label }: { hash: string | null | undefined; explorer: string | null | undefined; label?: string }) {
  if (!hash) return <span className="mono text-ink-3">—</span>;
  const url = explorerTx(explorer, hash);
  const text = label ?? shortHash(hash, 8);
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="mono inline-flex items-center gap-1 text-[#84b9f3] hover:underline" title={hash}>
      {text}
      <Icon name="ext" className="h-3 w-3" />
    </a>
  ) : (
    <span className="mono text-ink" title={hash}>
      {text}
    </span>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return <span className={`inline-block animate-spin rounded-full border-2 border-ink-3 border-t-series ${className}`} aria-label="loading" />;
}

export function ErrorNote({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2 text-sm text-ink">
      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-crit" />
      <span>{message}</span>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-sm text-ink-2">{children}</div>;
}
