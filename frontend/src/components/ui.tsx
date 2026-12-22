"use client";
import Link from "next/link";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, ChevronLeft, ChevronRight, CloudOff, Inbox, Info, Loader2, RefreshCw, Search, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import type { ApiError } from "@/services/api";
import { cx, words } from "@/utils/format";

type Kind = "primary" | "secondary" | "ghost" | "danger";
const KIND: Record<Kind, string> = { primary: "key key-brand text-on-brand", secondary: "key text-ink", ghost: "text-brand-ink transition-colors hover:bg-brand-soft", danger: "key key-bad text-bad" };
export function Button({ kind = "primary", icon: I, busy, small, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind; icon?: LucideIcon; busy?: boolean; small?: boolean }) {
  return <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={cx("inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold disabled:opacity-50", small ? "min-h-9 px-3 text-sm" : "min-h-11 px-4", KIND[kind], className)}>{busy ? <Loader2 className="size-4 animate-spin" /> : I && <I className="size-4" />}{children}</button>;
}
export function LinkButton({ href, kind = "secondary", small, icon: I, children }: { href: string; kind?: Kind; small?: boolean; icon?: LucideIcon; children: ReactNode }) {
  return <Link href={href} className={cx("inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold", small ? "min-h-9 px-3 text-sm" : "min-h-11 px-4", KIND[kind])}>{I && <I className="size-4" />}{children}</Link>;
}

const TONES = { good: "bg-good-soft text-good", warn: "bg-warn-soft text-warn", bad: "bg-bad-soft text-bad", info: "bg-info-soft text-info", brand: "bg-brand-soft text-brand-ink", plain: "bg-sunken text-ink-2" };
export type Tone = keyof typeof TONES;
const STATUS: Record<string, Tone> = { ACTIVE: "good", APPROVED: "good", PUBLISHED: "good", PRESENT: "good", COMMITTED: "good", CONNECTED: "good", RESOLVED: "good", COMPLETE: "good", SENT: "good", NEW: "good", CLEARED: "good", PENDING: "warn", SUBMITTED: "warn", LATE: "warn", WAITLISTED: "warn", INVITED: "warn", OPEN: "warn", PREVIEWED: "warn", NEEDS_RECONNECT: "warn", HIGH: "warn", UPDATE: "info", IN_PROGRESS: "info", EXCUSED: "info", TRANSFERRED: "info", COMPLETED: "info", GRADUATED: "info", REJECTED: "bad", ABSENT: "bad", CANCELLED: "bad", REVOKED: "bad", DEACTIVATED: "bad", FAILED: "bad", ERROR: "bad", CONFIRMED: "bad", URGENT: "bad", WITHHELD: "bad", WITHDRAWN: "bad" };
export const Badge = ({ tone = "plain", children }: { tone?: Tone; children: ReactNode }) => <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-semibold", TONES[tone])}>{children}</span>;
export const Status = ({ value, label }: { value: string; label?: string }) => <Badge tone={STATUS[value] ?? "plain"}>{label ?? words(value)}</Badge>;
export const SectionTag = ({ n }: { n?: number | null }) => (n ? <Badge tone="brand">Section {n}</Badge> : <span className="text-ink-3">No section</span>);

export function PageHeader({ title, about, children }: { title: ReactNode; about?: ReactNode; children?: ReactNode }) {
  return <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4"><div className="min-w-0"><h1 className="text-2xl font-extrabold tracking-tight sm:text-[28px]">{title}</h1>{about && <p className="mt-1 max-w-[68ch] text-ink-2">{about}</p>}</div>{children && <div className="flex flex-wrap gap-2">{children}</div>}</div>;
}
export function Card({ title, action, children, className, flush }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return <section className={cx("card min-w-0", className)}>{(title || action) && <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 px-5 pt-4">{title && <h2 className="text-[17px] font-bold">{title}</h2>}{action}</div>}<div className={cx(flush ? "pt-2" : "p-5", !!title && !flush && "pt-3")}>{children}</div></section>;
}
const TINT = { violet: "violet", blue: "blue", amber: "amber", green: "green" } as const;
/** The solid tile an icon sits on. Its colours come from the theme, so it works in light and dark. */
export const Chip = ({ icon: I, tint = "violet", className }: { icon: LucideIcon; tint?: keyof typeof TINT; className?: string }) => <span aria-hidden className={cx("chip grid shrink-0 place-items-center", className ?? "size-11")} style={{ "--c1": `var(--b-${tint})`, "--c2": `var(--b-${tint}-2)`, "--c3": `var(--b-${tint}-3)` } as CSSProperties}><I className="size-[46%]" strokeWidth={2.4} /></span>;
export function Stat({ icon, value, label, tint = "violet", href }: { icon: LucideIcon; value: ReactNode; label: string; tint?: keyof typeof TINT; href?: string }) {
  const inner = <><Chip icon={icon} tint={tint} className="mb-3 size-12" /><span className="block text-[28px] font-extrabold leading-tight tracking-tight tabular-nums">{typeof value === "number" ? value.toLocaleString("en-IN") : value}</span><span className="block text-sm font-medium text-ink-2">{label}</span></>;
  return href ? <Link href={href} className="card key-card block p-4">{inner}</Link> : <div className="card p-4">{inner}</div>;
}

export const Skeleton = ({ rows = 4 }: { rows?: number }) => <div role="status" aria-label="Loading" className="space-y-3">{Array.from({ length: rows }, (_, i) => <div key={i} className="h-11 animate-pulse rounded-xl bg-sunken" />)}</div>;
export function Empty({ title, children, icon: I = Inbox }: { title: string; children?: ReactNode; icon?: LucideIcon }) {
  return <div className="grid justify-items-center gap-2 px-4 py-10 text-center"><I className="size-8 text-ink-3" /><p className="font-semibold">{title}</p>{children && <div className="max-w-[48ch] text-sm text-ink-2">{children}</div>}</div>;
}
export function Problem({ error, retry }: { error: ApiError; retry?: () => void }) {
  const off = error.code === "OFFLINE";
  return <div role="alert" className="grid justify-items-center gap-3 px-4 py-10 text-center">{off ? <CloudOff className="size-8 text-ink-3" /> : <AlertTriangle className="size-8 text-warn" />}<p className="max-w-[52ch] font-medium">{error.message}</p>{retry && <Button kind="secondary" small icon={RefreshCw} onClick={retry}>Try again</Button>}</div>;
}
/** The four states every list goes through: loading, failed, empty and ready. */
export function Load<T>({ q, children, rows }: { q: { data?: T; error?: ApiError; loading: boolean; reload: () => void }; children: (d: T) => ReactNode; rows?: number }) {
  if (q.data !== undefined) return <>{q.error && <Note tone="warn">This may be out of date. {q.error.message}</Note>}{children(q.data)}</>;
  return q.error ? <Problem error={q.error} retry={q.reload} /> : <Skeleton rows={rows} />;
}
export function Note({ tone = "info", children }: { tone?: "info" | "warn" | "bad" | "good"; children: ReactNode }) {
  const I = { info: Info, warn: AlertTriangle, bad: AlertTriangle, good: CheckCircle2 }[tone];
  return <div role={tone === "bad" ? "alert" : undefined} className={cx("mb-4 flex gap-3 rounded-xl px-4 py-3 text-sm font-medium", TONES[tone])}><I className="mt-0.5 size-4 shrink-0" /><div className="min-w-0 [overflow-wrap:anywhere]">{children}</div></div>;
}
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: string; count?: number }[] }) {
  return <div role="tablist" className="well mb-5 flex w-fit max-w-full gap-1 overflow-x-auto rounded-2xl p-1.5 [scrollbar-width:none]">{items.map((t) => <button type="button" key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)} className={cx("flex min-h-10 items-center gap-2 whitespace-nowrap rounded-xl border border-transparent px-4 font-semibold", value === t.value ? "key text-brand-ink" : "text-ink-2 hover:text-ink")}>{t.label}{!!t.count && <span className="rounded-full bg-brand-soft px-2 text-xs text-brand-ink">{t.count}</span>}</button>)}</div>;
}
export const Avatar = ({ name, src, big }: { name: string; src?: string | null; big?: boolean }) => src ? <img src={src} alt="" className={cx("shrink-0 rounded-full object-cover", big ? "size-20" : "size-10")} /> : <span aria-hidden className={cx("grid shrink-0 place-items-center rounded-full bg-brand font-bold text-on-brand", big ? "size-20 text-2xl" : "size-10")}>{name.replace(/^(Prof|Dr|Mr|Ms|Mrs)\.?\s*/gi, "").split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase()}</span>;
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return <label className="relative block min-w-0 flex-1 basis-56"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" /><input type="search" className="input pl-9!" value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} /></label>;
}
export const Pick = ({ label, value, onChange, options, all }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][]; all?: string }) => <select aria-label={label} className="input w-auto! min-w-36 max-w-full" value={value} onChange={(e) => onChange(e.target.value)}>{all !== undefined && <option value="">{all}</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;

export function Modal({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); const y = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = y; }; }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} className={cx("m-auto w-[calc(100%-1.5rem)] card float p-0 text-ink backdrop:bg-[#060a1e]/60", wide ? "max-w-3xl" : "max-w-lg")}><div className="flex max-h-[88dvh] flex-col"><header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3"><h2 id={id} className="text-lg font-bold">{title}</h2><button type="button" aria-label="Close" onClick={onClose} className="grid size-11 place-items-center rounded-xl hover:bg-sunken"><X className="size-5" /></button></header><div className="overflow-y-auto p-5">{children}</div>{footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}</div></dialog>;
}

export interface Column<T> { key: string; label: string; render?: (r: T) => ReactNode; sort?: (r: T) => string | number | null | undefined; align?: "right" }
interface TableProps<T> { rows: T[]; columns: Column<T>[]; id?: (r: T) => string; onRow?: (r: T) => void; empty?: ReactNode; pageSize?: number; server?: { total: number; page: number; size: number; sort: string; dir: "asc" | "desc"; onPage: (p: number) => void; onSort: (k: string) => void }; selected?: Set<string>; onSelect?: (s: Set<string>) => void; loading?: boolean }
/** Sorts and pages by itself, or hands both to the server. On a phone each row becomes a card. */
export function Table<T>({ rows, columns, id = (r) => (r as { id: string }).id, onRow, empty, pageSize = 25, server, selected, onSelect, loading }: TableProps<T>) {
  const [sort, setSort] = useState<{ k: string; d: 1 | -1 } | null>(null), dir = sort?.d ?? 1, [page, setPage] = useState(1);
  const sorted = useMemo(() => { const c = sort && columns.find((x) => x.key === sort.k); if (!c?.sort || server) return rows; return [...rows].sort((a, b) => { const x = c.sort!(a), y = c.sort!(b); if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; return (x < y ? -1 : x > y ? 1 : 0) * dir; }); }, [rows, sort, columns, server]);
  const total = server?.total ?? sorted.length, size = server?.size ?? pageSize, pages = Math.max(1, Math.ceil(total / size)), now = Math.min(server?.page ?? page, pages), shown = server ? rows : sorted.slice((now - 1) * size, now * size);
  if (!total) return <>{empty ?? <Empty title="Nothing here yet" />}</>;
  const cell = (c: Column<T>, r: T) => (c.render ? c.render(r) : ((r as Record<string, ReactNode>)[c.key] ?? "–"));
  const toggle = (k: string) => { const s = new Set(selected); if (s.has(k)) s.delete(k); else s.add(k); onSelect!(s); };
  const every = shown.every((r) => selected?.has(id(r)));
  const active = (k: string) => (server ? server.sort === k && server.dir : sort?.k === k && (sort.d === 1 ? "asc" : "desc"));
  return <div className={cx(loading && "opacity-60 transition-opacity")}>
    <div className="hidden overflow-x-auto md:block"><table className="w-full border-collapse text-left"><thead><tr className="well text-sm">{onSelect && <th className="w-12 rounded-l-xl pl-4"><input type="checkbox" className="size-4 accent-[var(--brand)]" aria-label="Select everyone on this page" checked={every} onChange={() => { const s = new Set(selected); shown.forEach((r) => (every ? s.delete(id(r)) : s.add(id(r)))); onSelect(s); }} /></th>}{columns.map((c, i) => <th key={c.key} aria-sort={active(c.key) ? (active(c.key) === "asc" ? "ascending" : "descending") : undefined} className={cx("whitespace-nowrap px-4 py-2.5 font-semibold", c.align === "right" && "text-right", !i && !onSelect && "rounded-l-xl", i === columns.length - 1 && "rounded-r-xl")}>{c.sort ? <button type="button" className="inline-flex items-center gap-1 hover:text-brand-ink" onClick={() => (server ? server.onSort(c.key) : setSort((s) => ({ k: c.key, d: s?.k === c.key && s.d === 1 ? -1 : 1 })))}>{c.label}{active(c.key) === "asc" ? <ArrowUp className="size-3.5" /> : active(c.key) === "desc" ? <ArrowDown className="size-3.5" /> : null}</button> : c.label}</th>)}</tr></thead>
      <tbody>{shown.map((r) => <tr key={id(r)} onClick={onRow ? (e) => { if (!(e.target as HTMLElement).closest("a,button,input,select")) onRow(r); } : undefined} className={cx("border-b border-line last:border-0", onRow && "cursor-pointer hover:bg-sunken/60")}>{onSelect && <td className="pl-4"><input type="checkbox" className="size-4 accent-[var(--brand)]" aria-label="Select" checked={selected!.has(id(r))} onChange={() => toggle(id(r))} /></td>}{columns.map((c) => <td key={c.key} className={cx("px-4 py-3 align-middle", c.align === "right" && "text-right")}>{cell(c, r)}</td>)}</tr>)}</tbody></table></div>
    <ul className="divide-y divide-line md:hidden">{shown.map((r) => <li key={id(r)} onClick={onRow ? (e) => { if (!(e.target as HTMLElement).closest("a,button,input,select")) onRow(r); } : undefined} className="flex gap-3 px-4 py-4">{onSelect && <input type="checkbox" className="mt-1 size-5 accent-[var(--brand)]" aria-label="Select" checked={selected!.has(id(r))} onChange={() => toggle(id(r))} />}<dl className="grid min-w-0 flex-1 gap-1.5">{columns.map((c, i) => i === 0 ? <div key={c.key} className="font-semibold">{cell(c, r)}</div> : <div key={c.key} className="flex items-center justify-between gap-4 text-sm"><dt className="shrink-0 text-ink-3">{c.label}</dt><dd className="min-w-0 text-right">{cell(c, r)}</dd></div>)}</dl></li>)}</ul>
    {pages > 1 && <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-ink-2"><span>{((now - 1) * size + 1).toLocaleString("en-IN")}–{Math.min(now * size, total).toLocaleString("en-IN")} of {total.toLocaleString("en-IN")}</span><span className="flex gap-1">{([[ChevronLeft, -1, "Previous page"], [ChevronRight, 1, "Next page"]] as const).map(([I, d, l]) => <button type="button" key={l} aria-label={l} disabled={now + d < 1 || now + d > pages} onClick={() => (server ? server.onPage(now + d) : setPage(now + d))} className="key grid size-11 place-items-center rounded-xl disabled:opacity-40"><I className="size-4" /></button>)}</span></nav>}
  </div>;
}
/** Search and an optional filter above a table whose rows are already loaded. */
export function useFilter<T>(rows: T[] | undefined, text: (r: T) => string) {
  const [q, setQ] = useState("");
  const list = useMemo(() => { const s = q.trim().toLowerCase(); return (rows ?? []).filter((r) => !s || text(r).toLowerCase().includes(s)); }, [rows, q]); // eslint-disable-line
  return { q, setQ, list };
}
