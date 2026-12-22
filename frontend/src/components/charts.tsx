"use client";
import { useId, useState } from "react";
import { cx, shortDate } from "@/utils/format";
import { Empty } from "./ui";

/** One measure across a few names: a single hue, direct labels, and a tooltip with the detail. */
export function Bars({ data, label, max = 100, unit = "%" }: { data: { name: string; value: number; note?: string }[]; label: string; max?: number; unit?: string }) {
  const [on, set] = useState<number | null>(null);
  if (!data.length) return <Empty title="No marks yet">This fills in once marks are approved.</Empty>;
  // The plot box is exactly 0 to max, so a bar's top always sits where the gridlines say it does.
  return <figure><div className="relative mb-7 ml-9 mt-9 h-44">{[4, 3, 2, 1, 0].map((i) => <div key={i} aria-hidden className="absolute inset-x-0 border-t border-line" style={{ bottom: `${i * 25}%` }}><span className="absolute -left-9 -top-2.5 w-7 text-right text-xs text-ink-3">{(max / 4) * i}</span></div>)}
    <div className="absolute inset-0 flex items-end justify-around gap-[2px]">{data.map((d, i) => <div key={d.name} tabIndex={0} aria-label={`${d.name}: ${d.value}${unit}${d.note ? `, ${d.note}` : ""}`} onMouseEnter={() => set(i)} onMouseLeave={() => set(null)} onFocus={() => set(i)} onBlur={() => set(null)} className="group relative flex h-full min-w-0 flex-1 items-end justify-center">
      <div data-bar className="bar3d relative w-full max-w-14 group-hover:brightness-110" style={{ height: `${Math.min(100, (d.value / max) * 100)}%` }}><span className="absolute inset-x-[-12px] -top-8 translate-x-1 text-center text-[13px] font-bold tabular-nums">{d.value}{unit}</span></div><span className="absolute -bottom-6 max-w-full truncate px-0.5 text-[13px] text-ink-2" title={d.name}>{d.name.replace(/^Section /, data.length > 5 ? "Sec " : "Section ")}</span>
      {on === i && d.note && <span role="tooltip" className="pointer-events-none absolute z-10 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-bg shadow-lg" style={{ bottom: `calc(${Math.min(100, (d.value / max) * 100)}% + 38px)` }}>{d.note}</span>}</div>)}</div></div><figcaption className="text-center text-xs text-ink-3">{label}</figcaption></figure>;
}
/** Change over time with a crosshair. The dashed line is the college's minimum. */
export function Trend({ data, threshold, label }: { data: { date: string; percent: number | null }[]; threshold?: number; label: string }) {
  const [on, set] = useState<number | null>(null), id = useId();
  const pts = data.filter((d): d is { date: string; percent: number } => d.percent !== null);
  if (pts.length < 2) return <Empty title="Not enough classes yet">The trend appears after attendance on two or more days.</Empty>;
  const W = 600, H = 200, L = 34, R = 12, T = 14, B = 26, x = (i: number) => L + (i / (pts.length - 1)) * (W - L - R), y = (v: number) => T + (1 - v / 100) * (H - T - B), line = pts.map((p, i) => `${i ? "L" : "M"}${x(i)} ${y(p.percent)}`).join(""), p = on === null ? null : pts[on]!;
  return <figure className="relative"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={id} className="block w-full touch-pan-y" onMouseLeave={() => set(null)} onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); set(Math.max(0, Math.min(pts.length - 1, Math.round((((e.clientX - r.left) / r.width) * W - L) / ((W - L - R) / (pts.length - 1)))))); }}>
    <title id={id}>{`${label}. From ${pts[0]!.percent}% on ${shortDate(pts[0]!.date)} to ${pts.at(-1)!.percent}% on ${shortDate(pts.at(-1)!.date)}.`}</title>
    {[0, 25, 50, 75, 100].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line)" /><text x={L - 7} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--ink-3)">{v}</text></g>)}
    {threshold !== undefined && <><line x1={L} x2={W - R} y1={y(threshold)} y2={y(threshold)} stroke="var(--ink-3)" strokeDasharray="4 4" /><text x={W - R} y={y(threshold) + 13} textAnchor="end" fontSize="11" fill="var(--ink-2)">Minimum {threshold}%</text></>}
    <path d={`${line}L${x(pts.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} fill="var(--chart-soft)" /><path d={line} fill="none" stroke="var(--chart)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" style={{ filter: "drop-shadow(0 5px 4px var(--shade))" }} />
    {on !== null && <><line x1={x(on)} x2={x(on)} y1={T} y2={H - B} stroke="var(--line-strong)" /><circle cx={x(on)} cy={y(p!.percent)} r="5" fill="var(--chart)" stroke="var(--surface)" strokeWidth="2" /></>}
    {[...new Set([0, Math.floor((pts.length - 1) / 2), pts.length - 1])].map((i) => <text key={i} x={x(i)} y={H - 7} fontSize="11" fill="var(--ink-3)" textAnchor={i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"}>{shortDate(pts[i]!.date)}</text>)}
  </svg>{p && <span role="tooltip" className="pointer-events-none absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-bg shadow-lg" style={{ left: `${Math.max(12, Math.min(88, (x(on!) / W) * 100))}%` }}>{shortDate(p.date)}: {p.percent}%</span>}</figure>;
}
export function Meter({ percent, threshold }: { percent: number | null; threshold: number }) {
  if (percent === null) return <span className="text-sm text-ink-3">No classes yet</span>;
  const low = percent < threshold;
  return <div className="flex items-center gap-3"><div role="meter" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Attendance" className="tube relative h-3 min-w-20 flex-1 rounded-full"><div className={low ? "h-full rounded-full bg-[var(--bad)]" : "h-full rounded-full bg-[var(--chart)]"} style={{ width: `${percent}%` }} /><span className="absolute inset-y-0 w-0.5 bg-ink-3 shadow-none!" style={{ left: `${threshold}%` }} /></div><span className="w-14 text-right font-bold tabular-nums">{percent}%</span></div>;
}

/** A small weekly line for a table row. The dashed line is the minimum; hover or focus shows each week. */
export function Spark({ data, threshold, label }: { data: { date: string; percent: number | null }[]; threshold?: number; label: string }) {
  const [on, set] = useState<number | null>(null), pts = data.filter((d): d is { date: string; percent: number } => d.percent !== null);
  if (pts.length < 2) return <span className="text-sm text-ink-3">Too few weeks</span>;
  const W = 132, H = 40, P = 4, x = (i: number) => P + (i / (pts.length - 1)) * (W - 2 * P), y = (v: number) => P + (1 - v / 100) * (H - 2 * P), last = pts.at(-1)!, p = on === null ? null : pts[on]!;
  return <span className="relative inline-block align-middle"><svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${pts.map((d) => `week of ${shortDate(d.date)} ${d.percent}%`).join(", ")}`} tabIndex={0} className="block rounded-md focus-visible:outline-2 focus-visible:outline-[var(--brand)]" onFocus={() => set(pts.length - 1)} onBlur={() => set(null)} onMouseLeave={() => set(null)} onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); set(Math.max(0, Math.min(pts.length - 1, Math.round((((e.clientX - r.left) / r.width) * W - P) / ((W - 2 * P) / (pts.length - 1)))))); }}>
    {threshold !== undefined && <line x1={P} x2={W - P} y1={y(threshold)} y2={y(threshold)} stroke="var(--ink-3)" strokeDasharray="3 3" strokeWidth="1" />}
    <path d={pts.map((d, i) => `${i ? "L" : "M"}${x(i)} ${y(d.percent)}`).join("")} fill="none" stroke="var(--chart)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    <circle cx={x(on ?? pts.length - 1)} cy={y((p ?? last).percent)} r="3.5" fill={threshold !== undefined && (p ?? last).percent < threshold ? "var(--bad)" : "var(--chart)"} stroke="var(--surface)" strokeWidth="2" />
  </svg>{p && <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-bg shadow-lg">Week of {shortDate(p.date)}: {p.percent}%</span>}</span>;
}

/** How marks spread in each test, on one 0 to 100% scale: the line runs lowest to highest, the box holds the middle half, the tick is the middle mark and the dot the average. */
export function Ranges({ tests }: { tests: { name: string; outOf: number | null; count: number; average: number | null; min?: number; q1?: number; median?: number; q3?: number; max?: number }[] }) {
  const [on, set] = useState<string | null>(null);
  if (!tests.length) return <Empty title="No marks yet">Each test shows here once marks are entered.</Empty>;
  const L = (v: number) => `${Math.max(0, Math.min(100, v))}%`;
  return <figure><div className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-2"><span className="flex items-center gap-2"><span className="h-3 w-5 rounded-[4px] border-[1.5px] border-[var(--chart)] bg-[var(--chart-soft)]" />Middle half of marks</span><span className="flex items-center gap-2"><span className="h-3.5 w-0.5 bg-ink" />Middle mark</span><span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-[var(--chart)] ring-2 ring-[var(--surface)]" />Average</span></div>
    <ul className="space-y-1">{tests.map((t) => <li key={t.name} tabIndex={0} onMouseEnter={() => set(t.name)} onMouseLeave={() => set(null)} onFocus={() => set(t.name)} onBlur={() => set(null)} aria-label={`${t.name}: average ${t.average}%, middle half ${t.q1}% to ${t.q3}%, lowest ${t.min}%, highest ${t.max}%, ${t.count} marks`} className="grid grid-cols-[1fr_52px] items-center gap-x-3 gap-y-1 rounded-xl px-2 py-2 sm:grid-cols-[minmax(96px,150px)_1fr_52px] hover:bg-sunken/60 focus-visible:outline-2 focus-visible:outline-[var(--brand)]">
      <span className="col-span-2 min-w-0 sm:col-span-1"><b className="block truncate">{t.name}</b><span className="block text-xs text-ink-3">{t.outOf ? `Out of ${t.outOf}, ` : ""}{t.count} {t.count === 1 ? "mark" : "marks"}</span></span>
      <span className="relative h-8">{[0, 25, 50, 75, 100].map((g) => <span key={g} aria-hidden className="absolute inset-y-0 w-px bg-line" style={{ left: L(g) }} />)}
        {t.min !== undefined && <><span className="absolute top-1/2 h-[1.5px] -translate-y-1/2 bg-ink-3" style={{ left: L(t.min), width: `calc(${L(t.max!)} - ${L(t.min)})` }} /><span className="absolute top-1/2 h-5 -translate-y-1/2 rounded-[4px] border-[1.5px] border-[var(--chart)] bg-[var(--chart-soft)]" style={{ left: L(t.q1!), width: `max(3px, calc(${L(t.q3!)} - ${L(t.q1!)}))` }} /><span className="absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 bg-ink" style={{ left: L(t.median!) }} /></>}
        {t.average !== null && <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--chart)] ring-2 ring-[var(--surface)]" style={{ left: L(t.average) }} />}
        {on === t.name && <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-bg shadow-lg">Average {t.average}%. Middle half {t.q1}% to {t.q3}%. Lowest {t.min}%, highest {t.max}%.</span>}</span>
      <b className="text-right tabular-nums">{t.average}%</b></li>)}</ul>
    <div aria-hidden className="grid grid-cols-[1fr_52px] gap-3 px-2 text-xs text-ink-3 sm:grid-cols-[minmax(96px,150px)_1fr_52px]"><span className="max-sm:hidden" /><span className="relative h-5">{[0, 50, 100].map((g) => <span key={g} className={cx("absolute", g === 0 ? "" : g === 100 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${g}%` }}>{g}%</span>)}</span><span /></div></figure>;
}

/** A percentage as a thin bar. The tick marks something to compare with, such as the class average. */
export function Level({ percent, mark, label }: { percent: number | null; mark?: number | null; label: string }) {
  if (percent === null) return <span className="text-sm text-ink-3">No marks yet</span>;
  return <div className="flex items-center gap-3"><div role="meter" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label} className="tube relative h-3 min-w-20 flex-1 rounded-full"><div className="h-full rounded-full bg-[var(--chart)]" style={{ width: `${Math.min(100, percent)}%` }} />{mark != null && <span aria-hidden className="absolute -top-1 h-5 w-0.5 -translate-x-1/2 rounded-full bg-ink shadow-none!" style={{ left: `${Math.min(100, mark)}%` }} />}</div><span className="w-14 text-right font-bold tabular-nums">{percent}%</span></div>;
}
