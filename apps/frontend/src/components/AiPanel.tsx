import type { Assessment } from "../api";
import { fmtAgo } from "../lib/format";
import { DataBadge, Empty, Icon, RiskBadge, riskColor, Section, SourceBadge } from "./ui";

const ONCHAIN_LABEL: Record<Assessment["onchain"]["status"], string> = {
  NOT_REQUIRED: "Not required (below alert threshold)",
  COOLDOWN_SKIPPED: "Skipped — equivalent alert sent recently",
  CHAIN_DISABLED: "Recorded off-chain only (chain disabled)",
  QUEUED: "Queued for submission",
  SUBMITTED: "Submitted — awaiting confirmation",
  CONFIRMED: "Submitted & confirmed on origin chain",
  FAILED: "Submission failed",
};

function ScoreMeter({ score, level }: { score: number; level: Assessment["riskLevel"] }) {
  return (
    <div>
      <div className="flex items-baseline gap-1">
        <span className="text-4xl font-semibold tabular-nums text-ink">{score}</span>
        <span className="text-sm text-ink-2">/ 100</span>
      </div>
      <div className="mt-2 h-2 w-40 overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuenow={score} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full" style={{ width: `${score}%`, background: riskColor(level) }} />
      </div>
    </div>
  );
}

export function AiPanel({ assessment }: { assessment: Assessment | null | undefined }) {
  if (!assessment)
    return (
      <Section title="AI Risk Analysis">
        <Empty>No assessment yet. Add readings and run an analysis.</Empty>
      </Section>
    );
  const a = assessment;
  const raisedByGuardrail = a.aiProposal && a.aiProposal.riskLevel !== a.riskLevel;
  return (
    <Section
      title="AI Risk Analysis"
      subtitle={`Assessed ${fmtAgo(a.createdAt)} from ${a.readingCount} readings${a.latencyMs ? ` · ${(a.latencyMs / 1000).toFixed(1)}s` : ""}`}
      badge={<DataBadge kind="offchain" />}
      actions={<SourceBadge source={a.source} engine={a.engine} />}
    >
      <div className="flex flex-wrap items-start gap-8">
        <div className="space-y-3">
          <RiskBadge level={a.riskLevel} size="lg" />
          <ScoreMeter score={a.riskScore} level={a.riskLevel} />
        </div>
        <div className="min-w-[260px] flex-1 space-y-4">
          <div>
            <div className="label">{a.source === "AI" ? "AI explanation" : "Rule explanation"}</div>
            <p className="text-sm leading-relaxed text-ink">{a.reason}</p>
          </div>
          <div>
            <div className="label">Recommended action</div>
            <p className="text-sm leading-relaxed text-ink">{a.recommendedAction}</p>
          </div>
        </div>
      </div>

      <dl className="mt-5 grid grid-cols-1 gap-3 border-t border-line pt-4 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-ink-2">On-chain alert</dt>
          <dd className="mt-1 flex items-center gap-1.5 font-medium text-ink">
            <Icon name={a.onchain.status === "CONFIRMED" ? "check" : a.onchain.status === "FAILED" ? "alert" : "chain"} className="h-3.5 w-3.5 text-ink-2" />
            {ONCHAIN_LABEL[a.onchain.status]}
          </dd>
          {a.onchain.error && <dd className="mt-1 text-crit">{a.onchain.error}</dd>}
        </div>
        <div>
          <dt className="text-ink-2">Engine</dt>
          <dd className="mt-1 font-medium text-ink">
            {a.source === "AI" ? `${a.provider ?? "LLM"} · ${a.model ?? "unknown model"}` : "Deterministic threshold rules"}
          </dd>
          {a.fallbackReason && <dd className="mt-1 text-ink-2">Fallback reason: {a.fallbackReason}</dd>}
        </div>
        <div>
          <dt className="text-ink-2">Deterministic safety floor</dt>
          <dd className="mt-1 flex items-center gap-2">
            <RiskBadge level={a.deterministic.riskLevel} />
            <span className="text-ink-2 tabular-nums">score {a.deterministic.riskScore}</span>
          </dd>
        </div>
      </dl>

      {(a.deterministic.triggeredRules.length > 0 || a.guardrailsApplied.length > 0 || a.groundingWarnings.length > 0) && (
        <div className="mt-4 space-y-2 text-xs">
          {a.deterministic.triggeredRules.map((r) => (
            <div key={r} className="mono rounded bg-surface-2 px-2 py-1 text-ink-2">
              rule · {r}
            </div>
          ))}
          {raisedByGuardrail && (
            <div className="rounded border border-warn/40 bg-warn/10 px-2 py-1 text-ink">
              AI proposed {a.aiProposal!.riskLevel} ({a.aiProposal!.riskScore}); guardrails enforced {a.riskLevel}.
            </div>
          )}
          {a.guardrailsApplied.map((g) => (
            <div key={g} className="mono rounded border border-line px-2 py-1 text-ink-2">
              guardrail · {g}
            </div>
          ))}
          {a.groundingWarnings.map((g) => (
            <div key={g} className="rounded border border-serious/40 bg-serious/10 px-2 py-1 text-ink">
              {g}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
