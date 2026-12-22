"use client";
import { ClipboardPaste, Mail, MessageSquare, Plus, Search, Send, Trash2, Users, X } from "lucide-react";
import { useState } from "react";
import { useFeedback } from "@/contexts/feedback";
import { useSession } from "@/contexts/session";
import { useApi } from "@/hooks/useApi";
import { del, get, post, query } from "@/services/api";
import { ago, dateTime, plural } from "@/utils/format";
import { Badge, Button, Card, Empty, Load, Modal, Note, PageHeader } from "../ui";

type Kid = { id: string; fullName: string; prn: string };
/** Everyone in a group or section, page by page, so even a large one comes in whole. */
async function everyone(filter: Record<string, string>) {
  const out: Kid[] = [];
  for (let page = 1; page < 20; page++) { const r = await get<{ total: number; items: Kid[] }>(`/students${query({ ...filter, status: "ACTIVE", size: 200, page })}`); out.push(...r.items); if (out.length >= r.total || !r.items.length) break; }
  return out;
}

/** Chooses students four ways: by name or PRN, a whole group, a whole section, or a pasted column of PRNs. */
export function StudentPicker({ value, onChange }: { value: Map<string, Kid>; onChange: (m: Map<string, Kid>) => void }) {
  const { me } = useSession(), admin = me.roles.includes("ADMIN"), [find, setFind] = useState(""), [paste, setPaste] = useState<string | null>(null), [note, setNote] = useState<string | null>(null), [busy, setBusy] = useState(false), { run } = useFeedback();
  const hits = useApi<{ items: Kid[] }>(find.trim().length > 1 ? `/students${query({ q: find.trim(), status: "ACTIVE", size: 8 })}` : null), groups = useApi("/groups?status=ACTIVE"), sections = useApi(admin || me.sections.length ? "/sections" : null);
  const mine = (groups.data?.items ?? []).filter((g: any) => admin || !me.teacherId || g.teachers?.some((t: any) => t.id === me.teacherId) || me.sections.length), secs = (sections.data?.items ?? []).filter((s: any) => s.active && (admin || s.mine));
  const add = (list: Kid[]) => { const m = new Map(value); for (const k of list) m.set(k.id, k); onChange(m); return list.length; };
  const bulk = async (filter: Record<string, string>, name: string) => { setBusy(true); await run(async () => { const n = add(await everyone(filter)); setNote(`${plural(n, "student")} from ${name} added.`); }); setBusy(false); };
  const look = () => run(async () => { const r = await post("/students/lookup", { text: paste }); add(r.items); setNote(`${plural(r.items.length, "student")} found.${r.unknown.length ? ` Not found, or not your students: ${r.unknown.slice(0, 12).join(", ")}${r.unknown.length > 12 ? " and others" : ""}.` : ""}`); if (!r.unknown.length) setPaste(null); });
  return <div className="space-y-3">
    <div className="relative"><Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" /><input className="input pl-9!" aria-label="Find a student by name or PRN" placeholder="Find a student by name or PRN" value={find} onChange={(e) => setFind(e.target.value)} />
      {find.trim().length > 1 && <ul className="card absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto p-1">{(hits.data?.items ?? []).map((k) => <li key={k.id}><button type="button" className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-sunken" onClick={() => { add([k]); setFind(""); }}><span><b>{k.fullName}</b> <span className="text-sm text-ink-2">{k.prn}</span></span>{value.has(k.id) ? <Badge tone="good">Added</Badge> : <Plus className="size-4 text-brand-ink" />}</button></li>)}{hits.data && !hits.data.items.length && <li className="px-3 py-2 text-ink-2">No student matches.</li>}</ul>}</div>
    <div className="flex flex-wrap gap-2">
      <label className="flex items-center gap-2"><span className="sr-only">Add a whole group</span><select className="input w-auto! max-w-72" value="" disabled={busy} onChange={(e) => { const g = mine.find((x: any) => x.id === e.target.value); if (g) void bulk({ groupId: g.id }, g.name); }}><option value="">Add a whole group…</option>{mine.map((g: any) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      {secs.length > 0 && <label className="flex items-center gap-2"><span className="sr-only">Add a whole section</span><select className="input w-auto!" value="" disabled={busy} onChange={(e) => { const s = secs.find((x: any) => x.id === e.target.value); if (s) void bulk({ sectionId: s.id }, s.name); }}><option value="">Add a whole section…</option>{secs.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
      <Button small kind="secondary" icon={ClipboardPaste} onClick={() => setPaste(paste === null ? "" : null)}>Paste PRNs</Button></div>
    {paste !== null && <div className="well rounded-2xl p-4"><label htmlFor="msg-prns" className="mb-2 block font-semibold">Paste the PRN column from your sheet</label><textarea id="msg-prns" rows={4} className="input" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"250200014\n250200015"} /><Button small className="mt-3" disabled={!paste.trim()} onClick={look}>Find them</Button></div>}
    {note && <p className="text-sm text-ink-2" role="status">{note}</p>}
    {value.size > 0 && <div><div className="mb-2 flex items-center justify-between"><b>{plural(value.size, "student")} chosen</b><Button small kind="ghost" onClick={() => { onChange(new Map()); setNote(null); }}>Clear</Button></div><ul className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">{[...value.values()].map((k) => <li key={k.id}><Badge tone="brand">{k.fullName}<button type="button" aria-label={`Remove ${k.fullName}`} className="-mr-1 ml-1 rounded p-0.5 hover:bg-white/20" onClick={() => { const m = new Map(value); m.delete(k.id); onChange(m); }}><X className="size-3.5" /></button></Badge></li>)}</ul></div>}
  </div>;
}

function Compose({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState(new Map<string, Kid>()), [title, setTitle] = useState(""), [text, setText] = useState(""), [email, setEmail] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), { toast } = useFeedback();
  const send = async () => { setBusy(true); setError(null); try { const r = await post("/messages", { title, body: text, sendEmail: email, studentIds: [...to.keys()] }); toast(`Sent to ${plural(r.students, "student")}`); onDone(); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); } };
  return <Modal wide title="Message students" onClose={onClose} footer={<><span className="mr-auto self-center text-sm font-semibold">{to.size ? `To ${plural(to.size, "student")}` : "Choose who it's for"}</span><Button kind="secondary" onClick={onClose}>Cancel</Button><Button icon={Send} busy={busy} disabled={!to.size || title.trim().length < 2 || !text.trim()} onClick={send}>Send</Button></>}>
    {error && <Note tone="bad">{error}</Note>}
    <p className="mb-2 font-semibold">To</p><StudentPicker value={to} onChange={setTo} />
    <label className="mt-5 block"><span className="mb-1.5 block font-semibold">Subject</span><input className="input" maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Bring your lab record tomorrow" /></label>
    <label className="mt-4 block"><span className="mb-1.5 block font-semibold">Message</span><textarea className="input min-h-32" maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} /></label>
    <label className="mt-4 flex min-h-10 items-center gap-3"><input type="checkbox" className="size-5 accent-[var(--brand)]" checked={email} onChange={(e) => setEmail(e.target.checked)} />Also send by email</label>
    <p className="mt-1 text-sm text-ink-2">They see it in Messages and their notifications, and on their phone if they turned notifications on.</p>
  </Modal>;
}

/** For teachers, coordinators and Admin: write to students, and see what was sent and read. */
export function MessagesScreen() {
  const q = useApi("/messages/sent"), [open, setOpen] = useState(false), { ask, toast } = useFeedback();
  return <><PageHeader title="Messages" about="Write to any of your students: a few, a whole group or section, or a pasted list."><Button icon={Plus} onClick={() => setOpen(true)}>Message students</Button></PageHeader>
    <Load q={q}>{(d) => d.items.length ? <div className="space-y-4">{d.items.map((m: any) => <Card key={m.id}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1 basis-72"><h2 className="text-lg font-bold">{m.title}</h2><p className="text-sm text-ink-2">{dateTime(m.createdAt)}{!m.mine && `, by ${m.sender}`}</p></div><span className="flex flex-wrap items-center gap-2"><Badge><Users className="mr-1 size-3.5" />{plural(m.students, "student")}</Badge><Badge tone={m.read === m.students ? "good" : undefined}>Read by {m.read}</Badge>{m.sendEmail && <Badge><Mail className="mr-1 size-3.5" />Email</Badge>}<Button small kind="ghost" icon={Trash2} aria-label={`Delete ${m.title}`} onClick={() => ask({ title: `Delete "${m.title}"?`, body: "It disappears for every student who got it.", confirm: "Delete", danger: true }, async () => { await del(`/messages/${m.id}`); toast("Deleted"); q.reload(); })} /></span></div>
      <p className="mt-3 max-w-[70ch] whitespace-pre-line">{m.body}</p><p className="mt-3 text-sm text-ink-3">To {m.some.join(", ")}{m.students > m.some.length && ` and ${m.students - m.some.length} more`}</p></Card>)}</div> : <Card><Empty title="No messages sent yet" icon={MessageSquare}>Press Message students to write to one student, a group or a pasted list.</Empty></Card>}</Load>
    {open && <Compose onClose={() => setOpen(false)} onDone={q.reload} />}</>;
}

/** A student's messages from their teachers, coordinator and Admin. */
export function StudentMessages() {
  const q = useApi("/messages/mine");
  return <><PageHeader title="Messages" about="From your teachers, coordinator and the college office." />
    <Load q={q}>{(d) => d.items.length ? <div className="space-y-4">{d.items.map((m: any) => <Card key={m.id}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h2 className="text-lg font-bold">{m.title}</h2><p className="text-sm text-ink-2">{m.senderName}, {ago(m.createdAt)}</p></div>{m.new && <Badge tone="brand">New</Badge>}</div><p className="mt-3 max-w-[70ch] whitespace-pre-line">{m.body}</p></Card>)}</div> : <Card><Empty title="No messages yet" icon={MessageSquare}>Messages from your teachers appear here and in your notifications.</Empty></Card>}</Load></>;
}
