import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Reading } from "../api";
import { fmtTime, timeTick } from "../lib/format";

const AXIS = { stroke: "#6f7072", fontSize: 11 };
const SERIES = "#338ced";

interface Props {
  readings: Reading[];
  min: number;
  max: number;
  field?: "temperature" | "humidity";
  unit?: string;
  height?: number;
}

/**
 * Single-series time chart with the shipment's acceptable band shaded. One axis only;
 * humidity is a separate chart. Out-of-range points get a status-coloured marker + tooltip label.
 */
export function TemperatureChart({ readings, min, max, field = "temperature", unit = "°C", height = 260 }: Props) {
  const data = readings.map((r) => ({ t: new Date(r.timestamp).getTime(), v: r[field], sim: r.simulated }));
  const values = data.map((d) => d.v);
  const span = data.length ? data[data.length - 1]!.t - data[0]!.t : 0;
  const pad = field === "temperature" ? 1.5 : 10;
  const lo = Math.floor(Math.min(min, ...values) - pad);
  const hi = Math.ceil(Math.max(max, ...values) + pad);
  const out = (v: number) => v > max || v < min;

  return (
    <div style={{ height }} role="img" aria-label={`${field} history with acceptable range ${min} to ${max}${unit}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 56, bottom: 0, left: -8 }}>
          <CartesianGrid stroke="#2e2f31" strokeDasharray="0" vertical={false} />
          <ReferenceArea y1={min} y2={max} fill="#0aac23" fillOpacity={0.07} ifOverflow="extendDomain" />
          <ReferenceLine y={max} stroke="#9c9c9c" strokeDasharray="4 4" label={{ value: `max ${max}${unit}`, position: "right", fill: "#9c9c9c", fontSize: 11 }} />
          <ReferenceLine y={min} stroke="#9c9c9c" strokeDasharray="4 4" label={{ value: `min ${min}${unit}`, position: "right", fill: "#9c9c9c", fontSize: 11 }} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={timeTick(span)}
            tick={AXIS}
            stroke="#2e2f31"
            tickLine={false}
            minTickGap={40}
          />
          <YAxis domain={[lo, hi]} tick={AXIS} stroke="#2e2f31" tickLine={false} axisLine={false} width={44} unit={unit === "°C" ? "°" : "%"} />
          <Tooltip
            cursor={{ stroke: "#6f7072", strokeWidth: 1 }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0]!.payload as { t: number; v: number; sim: boolean };
              const bad = field === "temperature" && out(p.v);
              return (
                <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
                  <div className="text-ink-2">{fmtTime(p.t, true)}</div>
                  <div className="mt-0.5 text-sm font-semibold text-ink tabular-nums">
                    {p.v.toFixed(field === "temperature" ? 2 : 0)} {unit}
                  </div>
                  {bad && <div className="mt-0.5 font-medium text-crit">▲ Outside {min}–{max}{unit}</div>}
                  <div className="mt-0.5 text-ink-3">{p.sim ? "Simulated reading" : "Sensor API reading"}</div>
                </div>
              );
            }}
          />
          <Line
            type="monotone"
            dataKey="v"
            stroke={SERIES}
            strokeWidth={2}
            isAnimationActive={false}
            dot={(props: { cx?: number; cy?: number; payload?: { v: number }; index?: number }) => {
              const { cx, cy, payload, index } = props;
              if (cx === undefined || cy === undefined || !payload) return <g key={index} />;
              if (field === "temperature" && out(payload.v))
                return <circle key={index} cx={cx} cy={cy} r={5} fill="#dc3c3d" stroke="#191919" strokeWidth={2} />;
              return <g key={index} />;
            }}
            activeDot={{ r: 5, fill: SERIES, stroke: "#191919", strokeWidth: 2 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
