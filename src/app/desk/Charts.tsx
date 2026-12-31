import { useState } from "react";
import {
  ComposedChart,
  Line,
  Bar,
  ReferenceLine,
  ReferenceDot,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  ResponsiveContainer,
  CartesianGrid,
  Cell,
} from "recharts";
import { change, pct, fmt, money, clock, type N } from "@/lib/desk/model";
import type { Detail } from "@/lib/desk/detail";
import s from "./desk.module.css";
const colors = ["#51dcb0", "#ff778b", "#9d9aff", "#f9ba64"];
const views = [
  "Market cap",
  "Timeline",
  "Sampled ratios",
  "Flow",
  "Drawdown",
  "Confidence",
];
const time = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
  });
export default function Charts({ data }: { data: Detail }) {
  const { t, changes, series, flow } = data;
  const [tab, choose] = useState(0),
    [sol, units] = useState(false);
  const trail = [
    {
      at: t.at,
      mc: t.lock,
      price: t.lockPrice,
      liq: t.lockLiq ?? null,
      holders: null,
    },
    ...series,
  ];
  const values = trail
    .filter((v) => v.mc != null)
    .map((x) => ({ at: x.at, MC: x.mc!, gain: change(x.mc, t.lock) }));
  const sorted = [...values].sort((a, b) => a.MC - b.MC),
    low = sorted[0],
    high = sorted.at(-1);
  const returns = [15, 60, 360, 1440].map((m, i) => {
    const target = t.at + m * 60000;
    const point = values.find(
      (x) => x.at >= target && x.at <= target + m * 12000,
    );
    return {
      at: ["+15m", "+1h", "+6h", "+24h"][i],
      gain: point?.gain ?? null,
      est: point && point.at !== target,
    };
  });
  const bases = {
    price: trail.find((x) => (x.price ?? 0) > 0)?.price,
    liq: trail.find((x) => (x.liq ?? 0) > 0)?.liq,
    holders: trail.find((x) => (x.holders ?? 0) > 0)?.holders,
  };
  const index = (k: keyof typeof bases, v: N) => {
    const base = bases[k];
    return base && v != null ? (v * 100) / base : null;
  };
  const timeline = trail.map((x) => ({
    at: x.at,
    price: index("price", x.price),
    liquidity: index("liq", x.liq),
    holders: index("holders", x.holders),
  }));
  const points: Record<string, unknown>[] = [
    values,
    timeline,
    returns,
    flow,
    values,
    changes,
  ][tab];
  const seriesKeys = [
    ["MC"],
    ["price", "liquidity", "holders"],
    ["gain"],
    sol ? ["buySOL", "sellSOL"] : ["buys", "sells"],
    ["gain"],
    ["value"],
  ][tab];
  const confidence = tab === 5;
  const start = confidence
    ? Math.min(t.first ?? t.at, t.at, changes[0]?.at ?? t.at)
    : t.at;
  const end = Math.max(
    start + 60000,
    t.at,
    trail.at(-1)?.at ?? 0,
    changes.at(-1)?.at ?? 0,
  );
  return (
    <>
      <div className={s.tabs}>
        {views.map((v, i) => (
          <button key={v} aria-pressed={tab === i} onClick={() => choose(i)}>
            {v}
          </button>
        ))}
      </div>
      {tab === 0 && (
        <p>
          Lock {money(t.lock)} ·{" "}
          <span className={s.up}>Sampled peak {pct(high?.gain ?? null)}</span> ·{" "}
          <span className={s.down}>Sampled trough {pct(low?.gain ?? null)}</span>
        </p>
      )}
      {tab === 1 && (
        <p>
          Indexed to 100 at each metric’s first positive reading. Times in IST.
        </p>
      )}
      {tab === 2 && (
        <p>
          {returns.map((x) => (
            <span key={x.at}>
              {x.at} {pct(x.gain)}
              {x.est ? " est" : ""}　
            </span>
          ))}
        </p>
      )}
      {tab === 3 && (
        <p>
          Retained tracked-wallet receipts · 15m event-time intervals{" "}
          <button onClick={() => units(!sol)}>
            {sol ? "Show counts" : "Show native SOL delta"}
          </button>
        </p>
      )}
      {tab === 4 && (
        <p>
          Sampled dip {pct(low?.gain ?? null)} · From trough{" "}
          {pct(change(values.at(-1)?.MC ?? null, low?.MC ?? null))}
        </p>
      )}
      {confidence && <p>Confidence · 80 / 85 · recorded changes only</p>}
      {!points.some((x) => seriesKeys.some((k) => x[k] != null)) && (
        <p>No usable readings · fallback</p>
      )}
      {points.length ? (
        <ResponsiveContainer width="100%" height={235} minWidth={0}>
          <ComposedChart
            data={points}
            margin={{ top: 10, right: 15, left: 0, bottom: 0 }}
          >
            <CartesianGrid stroke="#2c3342" vertical={false} />
            <XAxis
              dataKey="at"
              type={tab === 2 ? "category" : "number"}
              domain={
                tab === 2
                  ? undefined
                  : tab === 3
                    ? ["dataMin", "dataMax"]
                    : [start, end]
              }
              tickFormatter={
                tab === 2 ? undefined : end - start > 86400000 ? clock : time
              }
              tick={{ fontSize: 10, fill: "#aab4c6" }}
              minTickGap={32}
            />
            <YAxis
              domain={
                confidence ? [0, 100] : tab === 0 ? ["auto", "auto"] : undefined
              }
              tickFormatter={(v) => (tab === 0 ? money(v) : fmt(v))}
              tick={{ fontSize: 10, fill: "#aab4c6" }}
              width={60}
            />
            <Tooltip
              contentStyle={{
                background: "#10151f",
                border: "1px solid #485067",
              }}
              labelFormatter={(v) => (tab === 2 ? String(v) : clock(Number(v)))}
              cursor={{ stroke: "#626d7f", fill: "#ffffff09" }}
            />
            {seriesKeys.length > 1 && <Legend />}
            {tab === 0 && t.lock != null && (
              <ReferenceLine
                y={t.lock}
                stroke={colors[3]}
                strokeDasharray="4 4"
              />
            )}
            {tab === 0 &&
              [low, high].map(
                (v, i) =>
                  v && (
                    <ReferenceDot
                      key={i}
                      x={v.at}
                      y={v.MC}
                      r={4}
                      fill={colors[1 - i]}
                      stroke="none"
                    />
                  ),
              )}
            {confidence && (
              <>
                <ReferenceLine x={t.at} stroke="white" label="Lock" />
                {[80, 85].map((v, i) => (
                  <ReferenceLine
                    key={v}
                    y={v}
                    stroke={colors[i + 2]}
                    strokeDasharray="5 4"
                  />
                ))}
              </>
            )}
            {tab === 2 || tab === 4 ? (
              <ReferenceLine y={0} stroke="#a7afbd" />
            ) : null}
            {seriesKeys.map((k, i) =>
              tab === 2 || tab === 3 ? (
                <Bar
                  key={k}
                  dataKey={k}
                  maxBarSize={42}
                  fill={colors[i]}
                  isAnimationActive={false}
                >
                  {tab === 2
                    ? returns.map((x) => (
                        <Cell
                          key={x.at}
                          fill={colors[(x.gain ?? 0) < 0 ? 1 : 0]}
                        />
                      ))
                    : null}
                </Bar>
              ) : (
                <Line
                  key={k}
                  dataKey={k}
                  name={confidence ? "Confidence" : k}
                  stroke={colors[tab === 4 ? 1 : i]}
                  type={confidence ? "stepAfter" : "linear"}
                  dot={{ r: 2 }}
                  connectNulls={tab === 1}
                  isAnimationActive={false}
                />
              ),
            )}
          </ComposedChart>
        </ResponsiveContainer>
      ) : (
        <p>0 readings · fallback</p>
      )}
      {confidence && (
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                <th>Time · IST</th>
                <th>Old → New</th>
                <th>Δ</th>
                <th>Token score</th>
                <th>Observed inputs</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((x, i) => (
                <tr key={i}>
                  <td data-label="Time · IST">{clock(x.at)}</td>
                  <td data-label="Old → New">
                    {x.old ?? "First"} → {x.value}
                  </td>
                  <td data-label="Δ">
                    {x.old == null ? "Start" : x.value - x.old}
                  </td>
                  <td data-label="Token score">
                    {x.tokenScore ?? "Not recorded"}
                  </td>
                  <td data-label="Inputs">{x.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details>
        <summary>Snapshots · {data.snapshots.length}</summary>
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                {[
                  "Time · IST",
                  "Price",
                  "MC",
                  "Liquidity",
                  "Holders",
                  "1h B / S",
                  "From lock",
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.snapshots.map((x, i) => (
                <tr key={i}>
                  <td data-label="Time · IST">
                    {clock(x.at)} · {x.source}
                  </td>
                  <td data-label="Price">{money(x.price)}</td>
                  <td data-label="MC">{money(x.mc)}</td>
                  <td data-label="Liquidity">{money(x.liq)}</td>
                  <td data-label="Holders">{fmt(x.holders)}</td>
                  <td data-label="1h B / S">
                    {fmt(x.buys)} / {fmt(x.sells)}
                  </td>
                  <td data-label="From lock">
                    {x.at >= t.at ? pct(change(x.mc, t.lock)) : "Pre-lock"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
