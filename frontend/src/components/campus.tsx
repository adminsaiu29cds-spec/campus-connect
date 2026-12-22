import Link from "next/link";
import { cx } from "@/utils/format";

export interface Block { id: string; name: string; value: number; href?: string }
const TINTS = ["violet", "blue", "violet", "amber", "blue", "violet", "green", "blue"];
const A = 46, B = 26.5; // half the width and depth of one plot, seen from above at 30 degrees
const at = (c: number, r: number) => [(c - r) * A, (c + r) * B] as const;
const pts = (...p: (readonly [number, number])[]) => p.map((q) => q.map((n) => Math.round(n * 10) / 10).join()).join(" ");

/**
 * The college as buildings. With students it is a chart: the height is the count and every roof carries its number,
 * so nothing depends on judging heights by eye. Without a label it is only a picture.
 */
export function Campus({ blocks, label, className }: { blocks: Block[]; label?: string; className?: string }) {
  const most = Math.max(1, ...blocks.map((b) => b.value)), cols = Math.ceil(blocks.length / 2), s = 0.74, gap = label ? 2.5 : 1.75, tall = label ? 44 : 74;
  const spot = blocks.map((b, i) => { const c = (i % cols) * 1.42 + (i >= cols ? 0.35 : 0), r = Math.floor(i / cols) * gap, [x, y] = at(c, r); return { ...b, x, y, h: b.value ? 20 + (b.value / most) * tall : 5, t: TINTS[i % TINTS.length]! }; }).sort((a, b) => a.y - b.y);
  const xs = spot.map((b) => b.x), ys = spot.map((b) => b.y), L = Math.min(...xs) - 86, R = Math.max(...xs) + 86, T = Math.min(...spot.map((b) => b.y - b.h)) - (label ? 58 : 34), D = Math.max(...ys) + 62;
  const far = at((cols - 1) * 1.42 + 0.35, gap), ground = pts([(L + R) / 2 + (0 - far[0]) / 2, Math.min(...ys) - 46], [R + 4, (Math.min(...ys) + Math.max(...ys)) / 2 + 12], [(L + R) / 2 + far[0] / 2, Math.max(...ys) + 50], [L - 4, (Math.min(...ys) + Math.max(...ys)) / 2 - 12]);
  return <svg viewBox={`${L - 8} ${T} ${R - L + 16} ${D - T + 6}`} className={cx("block w-full", className)} role={label ? "group" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <polygon points={ground} fill="var(--edge)" transform="translate(0 9)" /><polygon points={ground} fill="var(--wave-2)" stroke="var(--line-strong)" strokeWidth="1" strokeLinejoin="round" />
    {spot.map((b) => { const a = A * s, d = B * s, { x, y, h } = b, floors = Math.max(0, Math.floor((h - 12) / 15));
      const body = <g className={b.href && "transition-transform duration-150 hover:-translate-y-1"}>
        <polygon points={pts([x - a, y], [x, y + d], [x + a + 26, y + d * 0.1], [x + 26, y - d])} fill="var(--shade)" transform="translate(4 6)" opacity=".55" />
        <polygon points={pts([x - a, y - h], [x, y + d - h], [x, y + d], [x - a, y])} fill={`var(--b-${b.t}-2)`} /><polygon points={pts([x + a, y - h], [x, y + d - h], [x, y + d], [x + a, y])} fill={`var(--b-${b.t}-3)`} />
        {Array.from({ length: floors }, (_, f) => [0.2, 0.55].map((u, k) => { const px = a * u, w = a * 0.24, top = y - h + 11 + f * 15, sk = d / a; return <g key={`${f}${k}`}><polygon points={pts([x - a + px, top + px * sk], [x - a + px + w, top + (px + w) * sk], [x - a + px + w, top + (px + w) * sk + 7], [x - a + px, top + px * sk + 7])} fill="#ffe3a3" opacity={(f * 3 + k + b.name.length) % 4 ? 0.95 : 0.28} /><polygon points={pts([x + px, top + d - px * sk], [x + px + w, top + d - (px + w) * sk], [x + px + w, top + d - (px + w) * sk + 7], [x + px, top + d - px * sk + 7])} fill="#ffe3a3" opacity={(f * 2 + k) % 3 ? 0.7 : 0.18} /></g>; }))}
        <polygon points={pts([x, y - d - h], [x + a, y - h], [x, y + d - h], [x - a, y - h])} fill={`var(--b-${b.t})`} stroke="#ffffff66" strokeWidth="1" strokeLinejoin="round" />
      </g>;
      return b.href ? <Link key={b.id} href={b.href} aria-label={`${b.name}: ${b.value} students`}>{body}</Link> : <g key={b.id}>{body}</g>; })}
    {label && spot.map(({ id, x, y, h, name, value }) => <g key={id} className="pointer-events-none" textAnchor="middle" stroke="var(--surface)" strokeWidth="4" strokeLinejoin="round" style={{ paintOrder: "stroke" }}><text x={x} y={y - B * s - h - 21} fontSize="12" fontWeight="600" fill="var(--ink-2)">{name}</text><text x={x} y={y - B * s - h - 5} fontSize="17" fontWeight="800" fill="var(--ink)">{value.toLocaleString("en-IN")}</text></g>)}
  </svg>;
}
/** Seven sections, for screens that have no student data to show, such as sign-in. */
export const CampusPicture = ({ className }: { className?: string }) => <Campus className={className} blocks={[62, 88, 54, 96, 74, 90, 58].map((value, i) => ({ id: String(i), name: `Section ${i + 1}`, value }))} />;
