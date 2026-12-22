"use client";
import { BarChart3, Pencil, Plus, Users } from "lucide-react";
import { useState } from "react";
import { useFeedback } from "@/contexts/feedback";
import { useApi } from "@/hooks/useApi";
import { patch, post } from "@/services/api";
import { plural } from "@/utils/format";
import { FormModal } from "../form";
import { Badge, Button, Card, LinkButton, Load, Note, PageHeader } from "../ui";

export function SectionsScreen() {
  const q = useApi("/sections"), c = useApi("/coordinators"), [edit, setEdit] = useState<any>(null), { ask, toast } = useFeedback();
  return <><PageHeader title="Home sections" about="Where each student belongs administratively. Class groups are separate: a student keeps their section while attending groups with other sections."><Button icon={Plus} onClick={() => setEdit({})}>Add section</Button></PageHeader>
    <Load q={q}>{(d) => <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{d.items.map((s: any) => <Card key={s.id}><div className="flex items-start justify-between gap-3"><div className="flex items-center gap-3"><span className="grid size-12 place-items-center rounded-2xl bg-brand-soft text-xl font-extrabold text-brand-ink">{s.number}</span><div><h2 className="text-lg font-bold">{s.name}</h2><p className="text-sm text-ink-2">{plural(s.students, "student")}</p></div></div>{!s.active && <Badge tone="bad">Inactive</Badge>}</div>
      <p className="mt-4 text-sm"><span className="text-ink-3">Coordinator: </span>{s.coordinators.length ? s.coordinators.map((x: any) => x.name).join(", ") : "Not assigned"}</p>
      <div className="mt-4 flex flex-wrap gap-2"><LinkButton small icon={Users} href={`/admin/students?section=${s.id}`}>Students</LinkButton><LinkButton small icon={BarChart3} href={`/admin/reports?section=${s.id}`}>Reports</LinkButton><Button small kind="ghost" icon={Pencil} onClick={() => setEdit(s)}>Edit</Button><Button small kind="ghost" onClick={() => ask({ title: s.active ? `Deactivate ${s.name}?` : `Reactivate ${s.name}?`, body: s.active ? "No students can be placed here afterwards. Past records stay." : undefined, confirm: s.active ? "Deactivate" : "Reactivate", danger: s.active }, async () => { await patch(`/sections/${s.id}`, { active: !s.active }); toast("Saved"); q.reload(); })}>{s.active ? "Deactivate" : "Reactivate"}</Button></div></Card>)}</div>}</Load>
    {edit && c.data && <FormModal title={edit.id ? `Edit Section ${edit.number}` : "Add section"} fields={edit.id ? [{ name: "name", label: "Name", required: true }, { name: "coordinatorIds", label: "Coordinators", type: "multi", options: c.data.items.filter((x: any) => x.active).map((x: any) => [x.id, x.name]) }] : [{ name: "number", label: "Section number", type: "number", required: true, min: 1, step: "1" }, { name: "name", label: "Name", placeholder: "Section 8", help: "Leave empty to use the number." }]} initial={edit.id ? { name: edit.name, coordinatorIds: edit.coordinators.map((x: any) => x.id) } : { number: Math.max(0, ...(q.data?.items ?? []).map((x: any) => x.number)) + 1 }} onClose={() => setEdit(null)} onSubmit={async (v) => { await (edit.id ? patch(`/sections/${edit.id}`, v) : post("/sections", v)); toast("Saved"); q.reload(); }}>{edit.id && <Note>The section number stays {edit.number}. Renaming changes only what people see.</Note>}</FormModal>}</>;
}
