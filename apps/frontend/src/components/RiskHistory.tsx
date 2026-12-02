import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ReferenceLine } from "recharts";
import type { Assessment } from "../api";
import { fmtTime, timeTick } from "../lib/format";
import { Empty, RiskBadge, riskColor, Section, SourceBadge } from "./ui";

const AXIS = { stroke: "#6f7072", fontSize: 11 };

export function RiskHistory({ history }: { history: Assessment[] }) {
  if (!history.length)
    return (
      <Section title="Risk assessment history">
        <Empty>No assessments yet.</Empty>
      </Section>
    );
  const pts = [...history].reverse().map((a) => ({ t: new Date(a.createdAt).getTime(), score: a.riskScore, a }));
  const span = pts.length ? pts[pts.length - 1]!.t - pts[0]!.t : 0;
  return (
    <Section title="Risk assessment history" subtitle="Risk score per assessment. Bands: NORMAL < 40 ≤ WARNING < 70 ≤ CRITICAL">
      <div style={{ height: 160 }} role="img" aria-label="Risk score history">
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 8, right: 16, bottom: 0, left: -16 }}>
            <CartesianGrid stroke="#2e2f31" vertical={false} />
            <ReferenceLine y={40} stroke="#3a3b3d" strokeDasharray="4 4" />
            <ReferenceLine y={70} stroke="#3a3b3d" strokeDasharray="4 4" />
            <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={timeTick(span)} tick={AXIS} stroke="#2e2f31" tickLine={false} minTickGap={40} />
            <YAxis dataKey="score" domain={[0, 100]} ticks={[0, 40, 70, 100]} tick={AXIS} stroke="#2e2f31" tickLine={false} axisLine={false} />
            <Tooltip
              cursor={false}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const a = (payload[0]!.payload as { a: Assessment }).a;
                return (
                  <div className="space-y-1 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
                    <div className="text-ink-2">{fmtTime(a.createdAt, true)}</div>
                    <div className="flex items-center gap-2">
                      <RiskBadge level={a.riskLevel} /> <span className="tabular-nums text-ink">score {a.riskScore}</span>
                    </div>
                    <div className="text-ink-2">{a.temperatureAtAssessment.toFixed(1)} °C · {a.source === "AI" ? "AI" : "fallback"}</div>
                  </div>
                );
              }}
            />
            <Scatter
              data={pts}
              isAnimationActive={false}
              shape={(p: { cx?: number; cy?: number; payload?: { a: Assessment } }) => (
                <circle cx={p.cx} cy={p.cy} r={5} fill={riskColor(p.payload?.a.riskLevel)} stroke="#191919" strokeWidth={2} />
              )}
            />
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 max-h-72 overflow-auto">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-surface text-ink-2">
            <tr>
              <th className="py-2 pr-3 font-medium">Time</th>
              <th className="py-2 pr-3 font-medium">Level</th>
              <th className="py-2 pr-3 text-right font-medium">Score</th>
              <th className="py-2 pr-3 text-right font-medium">Temp</th>
              <th className="py-2 pr-3 font-medium">Source</th>
              <th className="py-2 font-medium">On-chain</th>
            </tr>
          </thead>
          <tbody>
            {history.map((a) => (
              <tr key={a._id} className="border-t border-line">
                <td className="py-2 pr-3 text-ink-2 tabular-nums">{fmtTime(a.createdAt, true)}</td>
                <td className="py-2 pr-3"><RiskBadge level={a.riskLevel} /></td>
                <td className="py-2 pr-3 text-right tabular-nums text-ink">{a.riskScore}</td>
                <td className="py-2 pr-3 text-right tabular-nums text-ink">{a.temperatureAtAssessment.toFixed(1)} °C</td>
                <td className="py-2 pr-3"><SourceBadge source={a.source} engine={a.engine} /></td>
                <td className="py-2 mono text-ink-2">{a.onchain.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
