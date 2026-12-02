import { api } from "./api";
import { DataBadge, Icon } from "./components/ui";
import { navigate, useHashRoute, usePoll } from "./lib/hooks";
import { DemoPage } from "./pages/Demo";
import { OverviewPage } from "./pages/Overview";
import { ShipmentDetailPage } from "./pages/ShipmentDetail";
import { ShipmentsPage } from "./pages/Shipments";

function StatusDot({ ok, label, detail }: { ok: boolean | null; label: string; detail?: string }) {
  return (
    <div className="flex items-start gap-2 text-xs">
      <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${ok === null ? "bg-ink-3" : ok ? "bg-good" : "bg-crit"}`} />
      <div>
        <div className="text-ink">{label}</div>
        {detail && <div className="text-ink-3">{detail}</div>}
      </div>
    </div>
  );
}

export function App() {
  const route = useHashRoute();
  const health = usePoll(api.health, [], 10_000);
  const cfg = usePoll(api.config, []);
  const h = health.data;
  const chain = cfg.data?.chain;

  const nav = [
    { path: "/", label: "Overview", active: route.length === 0 },
    { path: "/shipments", label: "Shipments", active: route[0] === "shipments" },
    { path: "/demo", label: "End-to-end demo", active: route[0] === "demo" },
  ];

  let page;
  if (route[0] === "shipments" && route[1]) page = <ShipmentDetailPage id={route[1]} />;
  else if (route[0] === "shipments") page = <ShipmentsPage />;
  else if (route[0] === "demo") page = <DemoPage />;
  else page = <OverviewPage />;

  const aiLabel = !h ? "AI engine" : !h.ai.reachable ? "AI engine offline" : h.ai.mode === "AI" ? "AI engine · LLM active" : "AI engine · deterministic mode";

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-line bg-surface p-5 md:flex">
        <button className="flex items-center gap-2" onClick={() => navigate("/")}>
          <svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden>
            <rect width="32" height="32" rx="8" fill="#222324" />
            <path d="M16 5v22M6.5 10.5l19 11M6.5 21.5l19-11" stroke="#338ced" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <div className="text-left">
            <div className="text-sm font-semibold text-ink">ColdChain AI</div>
            <div className="text-[11px] text-ink-3">Risk monitoring · cross-chain response</div>
          </div>
        </button>
        <nav className="mt-8 space-y-1">
          {nav.map((n) => (
            <button
              key={n.path}
              onClick={() => navigate(n.path)}
              className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${n.active ? "bg-surface-2 font-medium text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"}`}
            >
              {n.label}
            </button>
          ))}
        </nav>

        <div className="mt-8 space-y-3 border-t border-line pt-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">System</div>
          <StatusDot ok={h ? h.mongo === "connected" : null} label="Backend API" detail={h ? `MongoDB ${h.mongo}` : undefined} />
          <StatusDot ok={h ? h.ai.reachable : null} label={aiLabel} detail={h?.ai.model ?? undefined} />
          {chain && (
            <>
              <StatusDot ok={chain.mode === "onchain"} label={`Origin · ${chain.origin.name}`} detail={chain.mode === "disabled" ? "chain disabled" : undefined} />
              <StatusDot ok={chain.mode === "onchain" ? chain.reactive.configured : null} label={`Reactive · ${chain.reactive.name}`} />
              <StatusDot ok={chain.mode === "onchain" ? chain.destination.configured : null} label={`Destination · ${chain.destination.name}`} />
              {chain.origin.isLocal && <DataBadge kind="local" />}
            </>
          )}
        </div>

        <p className="mt-auto text-[11px] leading-relaxed text-ink-3">
          Hackathon demonstration on testnets with simulated sensor data. Not a certified medical, pharmaceutical or regulatory
          safety system. Product disposition remains a human quality decision.
        </p>
      </aside>

      <div className="flex-1">
        <header className="flex items-center justify-between border-b border-line bg-surface px-4 py-3 md:hidden">
          <span className="font-semibold">ColdChain AI</span>
          <div className="flex gap-3 text-sm">
            {nav.map((n) => (
              <button key={n.path} onClick={() => navigate(n.path)} className={n.active ? "text-ink" : "text-ink-2"}>
                {n.label.split(" ")[0]}
              </button>
            ))}
          </div>
        </header>
        <main className="mx-auto max-w-[1400px] p-4 md:p-8">
          {health.error && !h && (
            <div className="mb-4 flex items-center gap-2 rounded-lg border border-crit/40 bg-crit/10 px-3 py-2 text-sm">
              <Icon name="alert" className="h-4 w-4 text-crit" /> Backend unreachable: {health.error}
            </div>
          )}
          {page}
        </main>
      </div>
    </div>
  );
}
