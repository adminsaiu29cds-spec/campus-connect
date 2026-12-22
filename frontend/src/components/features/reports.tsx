"use client";
import { BarChart3, Download } from "lucide-react";
import { useEffect, useState } from "react";
import { useFeedback } from "@/contexts/feedback";
import { useSession } from "@/contexts/session";
import { useApi } from "@/hooks/useApi";
import { download, query } from "@/services/api";
import { cx, date, plural, words } from "@/utils/format";
import { Badge, Button, Card, Empty, Load, PageHeader, Pick, Table } from "../ui";

const EMPTY = { from: "", to: "", sectionId: "", subjectId: "", groupId: "" };
export function ReportsScreen() {
  const { me } = useSession(), { run } = useFeedback(), list = useApi("/reports"), sections = useApi("/sections"), subjects = useApi("/subjects"), [key, setKey] = useState(""), [f, setF] = useState(EMPTY), [busy, setBusy] = useState("");
  useEffect(() => { const p = new URLSearchParams(location.search), s = p.get("section"), r = p.get("report"); if (s) setF((x) => ({ ...x, sectionId: s })); if (r) setKey(r); }, []);
  const now = key || list.data?.items[0]?.key, dated = now?.startsWith("attendance"), whole = now === "workload", sent = { ...(whole ? {} : f), ...(dated ? {} : { from: "", to: "" }) }, wrong = dated && f.from && f.to && f.to < f.from;
  const q = useApi(now && !wrong ? `/reports/${now}${query(sent)}` : null), admin = me.roles.includes("ADMIN"), mine = (sections.data?.items ?? []).filter((s: any) => admin || s.mine), subject = subjects.data?.items.find((s: any) => s.id === f.subjectId), up = (k: string, v: string) => setF({ ...f, [k]: v, ...(k === "subjectId" ? { groupId: "" } : {}) });
  const save = async (format: string) => { setBusy(format); await run(() => download(`/reports/${now}${query({ ...sent, format })}`)); setBusy(""); };
  return <><PageHeader title="Reports" about={admin ? "Live figures from the college's records. Exports contain exactly what you see here." : "Figures for the students and groups you are responsible for."} />
    <Load q={list}>{(d) => <div className="grid items-start gap-5 lg:grid-cols-[210px_minmax(0,1fr)]"><Card flush><div className="p-2"><div className="lg:hidden"><Pick label="Report" value={now} onChange={setKey} options={d.items.map((r: any) => [r.key, r.title])} /></div><ul className="hidden space-y-0.5 lg:block">{d.items.map((r: any) => <li key={r.key}><button type="button" aria-pressed={r.key === now} onClick={() => setKey(r.key)} className={cx("min-h-10 w-full rounded-xl px-3 py-2 text-left font-semibold", r.key === now ? "bg-brand-soft text-brand-ink" : "hover:bg-sunken")}>{r.title}</button></li>)}</ul></div></Card>
      <Card flush title={d.items.find((r: any) => r.key === now)?.title} action={<div className="flex flex-wrap gap-2">{([["xlsx", "Excel"], ["csv", "CSV"], ["pdf", "PDF"]] as const).map(([k, l]) => <Button key={k} small kind="secondary" icon={Download} busy={busy === k} disabled={!q.data?.total || !!wrong} onClick={() => save(k)}>{l}</Button>)}</div>}>
        <p className="px-5 pb-3 text-ink-2">{d.items.find((r: any) => r.key === now)?.about}.</p>{!whole && <div className="flex flex-wrap items-end gap-3 px-5 pb-4">{dated && <>{([["from", "From"], ["to", "To"]] as const).map(([k, l]) => <label key={k} className="block text-sm font-semibold"><span className="mb-1 block">{l}</span><input type="date" className="input w-40! font-normal" value={f[k]} onChange={(e) => up(k, e.target.value)} /></label>)}</>}{mine.length > 0 && <Pick label="Section" all={admin ? "All sections" : "All my students"} value={f.sectionId} onChange={(v) => up("sectionId", v)} options={mine.map((s: any) => [s.id, s.name])} />}<Pick label="Subject" all="All subjects" value={f.subjectId} onChange={(v) => up("subjectId", v)} options={(subjects.data?.items ?? []).map((s: any) => [s.id, s.name])} />{subject && <Pick label="Group" all="All groups" value={f.groupId} onChange={(v) => up("groupId", v)} options={subject.groups.map((g: any) => [g.id, `${g.kind === "LECTURE" ? "" : `${words(g.kind)} `}Group ${g.number}`])} />}{Object.values(f).some(Boolean) && <Button small kind="ghost" onClick={() => setF(EMPTY)}>Clear</Button>}</div>}
        {wrong ? <Empty title="The end date is before the start date" icon={BarChart3} /> : <Load q={q}>{(r: any) => <div className={cx(r.columns.length > 7 && "md:[&_td]:px-2.5 md:[&_th]:px-2.5")}><Table key={now + JSON.stringify(sent)} loading={q.loading} rows={r.rows.map((row: any[], i: number) => ({ id: String(i), row }))} empty={<Empty title="Nothing to report for this choice" icon={BarChart3}>Try a wider date range, or clear the filters.</Empty>} columns={r.columns.map((label: string, i: number) => { const num = r.rows.some((x: any[]) => typeof x[i] === "number") && !/^(Section|Home section|Year|Semester|Group)$/.test(label); return { key: String(i), label, align: num ? "right" as const : undefined, sort: (x: any) => x.row[i], render: (x: any) => cell(label, x.row[i], i === 0) }; })} />{r.total > r.rows.length && <p className="px-5 py-3 text-sm text-ink-2">Showing the first {plural(r.rows.length, "row")} of {r.total.toLocaleString("en-IN")}. Exports contain all of them.</p>}</div>}</Load>}</Card></div>}</Load></>;
}
function cell(label: string, v: string | number | null | undefined, first: boolean) {
  if (v === null || v === undefined || v === "") return "–";
  if (label === "Status" || label === "State") return v === "Shortage" ? <Badge tone="bad">Shortage</Badge> : v === "OK" ? <Badge tone="good">OK</Badge> : /^[A-Z_]+$/.test(String(v)) ? words(String(v)) : v;
  if (label.endsWith("%")) return `${v}%`;
  if (typeof v === "string" && /^\d{4}-\d\d(-\d\d)?$/.test(v)) { const t = v.length > 7 ? date(v) : new Date(`${v}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" }); return first ? <b>{t}</b> : t; }
  return first ? <b>{v}</b> : v;
}
