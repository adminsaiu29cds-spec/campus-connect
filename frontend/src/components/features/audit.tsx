"use client";
import { ScrollText } from "lucide-react";
import { useEffect, useState } from "react";
import { useApi } from "@/hooks/useApi";
import { query } from "@/services/api";
import { dateTime, words } from "@/utils/format";
import { Badge, Card, Empty, Load, Modal, PageHeader, Pick, SearchBox, Table } from "../ui";

export function AuditScreen() {
  const [f, set] = useState({ q: "", action: "", page: 1 }), [search, setSearch] = useState(""), [open, setOpen] = useState<any>(null), q = useApi(`/system/audit${query({ ...f, size: 50 })}`);
  useEffect(() => { const t = setTimeout(() => set((x) => (x.q === search ? x : { ...x, q: search, page: 1 })), 250); return () => clearTimeout(t); }, [search]);
  return <><PageHeader title="Audit log" about="Who changed what, and when. Entries can't be edited or removed here." /><Card flush><div className="flex flex-wrap gap-3 px-5 pb-4 pt-3"><SearchBox value={search} onChange={setSearch} placeholder="Name or what happened" /><Pick label="Area" all="Everything" value={f.action} onChange={(action) => set({ ...f, action, page: 1 })} options={(q.data?.areas ?? []).map((a: string) => [a, AREA[a] ?? words(a)])} /></div>
    <Load q={q}>{(d) => <Table rows={d.items} loading={q.loading} onRow={setOpen} empty={<Empty title={f.q || f.action ? "Nothing matches" : "Nothing recorded yet"} icon={ScrollText} />} server={{ total: d.total, page: d.page, size: d.size, sort: "", dir: "desc", onSort: () => {}, onPage: (page) => set({ ...f, page }) }} columns={[{ key: "summary", label: "What happened", render: (x: any) => <button type="button" className="text-left font-semibold hover:text-brand-ink hover:underline" onClick={() => setOpen(x)}>{x.summary}</button> }, { key: "actorName", label: "Who" }, { key: "at", label: "When", render: (x: any) => <span className="whitespace-nowrap">{dateTime(x.at)}</span> }]} />}</Load></Card>
    {open && <Modal wide title="Audit entry" onClose={() => setOpen(null)}><p className="text-lg font-semibold">{open.summary}</p><p className="mt-1 text-ink-2">{open.actorName}, {dateTime(open.at)}</p><p className="mt-3 flex flex-wrap gap-2"><Badge>{open.action}</Badge>{open.ip && <Badge>From {open.ip}</Badge>}</p>{open.details && Object.keys(open.details).length > 0 && <><h3 className="mb-2 mt-5 font-bold">Details</h3><pre className="max-h-96 overflow-auto rounded-xl bg-sunken p-4 text-sm">{JSON.stringify(open.details, null, 2)}</pre></>}</Modal>}</>;
}
const AREA: Record<string, string> = { auth: "Sign-in and passwords", account: "Logins issued", change: "Class changes", enrolment: "Enrolments", flag: "Attendance flags", grades: "Grade scale", tt: "Timetable" };
