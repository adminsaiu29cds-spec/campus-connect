"use client";
import { Download, Eye, EyeOff, Lock, MessageSquareQuote, Plus, Star, Trash2, Unlock } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useFeedback } from "@/contexts/feedback";
import { useApi } from "@/hooks/useApi";
import { del, download, get, patch, post } from "@/services/api";
import { cx, dateTime, plural } from "@/utils/format";
import { Badge, Button, Card, Empty, Load, Modal, Note, PageHeader, Table } from "../ui";

const WORDS = ["Poor", "Fair", "Good", "Very good", "Excellent"];
type Q = { id: string; label: string; kind: "SCALE" | "TEXT"; required: boolean };
const score = (v: number | null) => (v === null ? "–" : v.toFixed(1));

/** An average out of 5 as a thin bar, with the number beside it. */
function OutOf5({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <span className="text-sm text-ink-3">No ratings</span>;
  return <div className="flex items-center gap-3"><div role="meter" aria-valuenow={value} aria-valuemin={1} aria-valuemax={5} aria-label={label} className="tube relative h-3 min-w-20 flex-1 rounded-full"><div className="h-full rounded-full bg-[var(--chart)]" style={{ width: `${(value / 5) * 100}%` }} /></div><span className="w-16 text-right font-bold tabular-nums">{score(value)}<span className="font-normal text-ink-3"> / 5</span></span></div>;
}
/** How many gave each score, as five small bars. Hover or focus a bar for its count. */
function Spread({ counts, label }: { counts: number[]; label: string }) {
  const [on, set] = useState<number | null>(null), top = Math.max(1, ...counts);
  return <span className="relative inline-flex items-end gap-[2px]" role="img" aria-label={`${label}: ${counts.map((n, i) => `${n} gave ${i + 1}`).join(", ")}`}>{counts.map((n, i) => <span key={i} tabIndex={0} onMouseEnter={() => set(i)} onMouseLeave={() => set(null)} onFocus={() => set(i)} onBlur={() => set(null)} className="flex w-5 flex-col items-center gap-0.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"><span className="flex h-8 w-full items-end"><span className="w-full rounded-t-[3px] bg-[var(--chart)]" style={{ height: `${n ? Math.max(8, (n / top) * 100) : 0}%` }} /></span><span className="text-[11px] tabular-nums text-ink-3">{i + 1}</span></span>)}
    {on !== null && <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-bg shadow-lg">{plural(counts[on]!, "student")} gave {on + 1} ({WORDS[on]})</span>}</span>;
}
/** One teacher's results: each question, then the written answers. */
function Summary({ s }: { s: any }) {
  return <div className="space-y-5"><ul className="divide-y divide-line">{s.questions.map((q: any) => <li key={q.id} className="grid items-center gap-x-5 gap-y-2 py-3 first:pt-0 sm:grid-cols-[1fr_minmax(180px,260px)_auto]"><span className="font-medium">{q.label}</span><OutOf5 value={q.average} label={q.label} /><Spread counts={q.counts} label={q.label} /></li>)}</ul>
    <div><h3 className="mb-2 flex items-center gap-2 font-bold"><MessageSquareQuote className="size-5 text-brand-ink" />What students wrote</h3>{s.comments.length ? <ul className="space-y-2">{s.comments.map((c: any, i: number) => <li key={i} className="well rounded-xl px-4 py-3"><p>{c.text}</p>{new Set(s.comments.map((x: any) => x.question)).size > 1 && <p className="mt-1 text-xs text-ink-3">{c.question}</p>}</li>)}</ul> : <p className="text-sm text-ink-3">No written answers.</p>}</div></div>;
}

// ── Admin ──
export function FeedbackAdmin() {
  const q = useApi("/feedback/rounds"), [make, setMake] = useState(false), { run, ask } = useFeedback();
  return <><PageHeader title="Teacher feedback" about="Students rate each of their teachers this term. Names are never stored with the answers.">{<Button kind="primary" icon={Plus} onClick={() => setMake(true)}>Start feedback</Button>}</PageHeader>
    <Load q={q}>{(d) => d.items.length ? <Card flush><Table rows={d.items} columns={[
      { key: "title", label: "Feedback", render: (r: any) => <Link href={`/admin/feedback/${r.id}`} className="font-semibold hover:underline">{r.title}<span className="block text-sm font-normal text-ink-3">{r.term}, started {dateTime(r.createdAt)}</span></Link> },
      { key: "open", label: "Status", render: (r: any) => r.open ? <Badge tone="good">Open{r.closesAt ? ` until ${dateTime(r.closesAt)}` : ""}</Badge> : <Badge>Closed</Badge> },
      { key: "students", label: "Students answered", render: (r: any) => <span className="tabular-nums">{r.students}{r.expected ? ` of ${r.expected}` : ""}</span> },
      { key: "answers", label: "Answers", align: "right", render: (r: any) => <span className="tabular-nums">{r.answers}</span> },
      { key: "show", label: "Teachers see results", render: (r: any) => r.showTeachers ? "Yes, after it closes" : "No" },
      { key: "do", label: "", render: (r: any) => <span className="flex justify-end gap-1"><Button small kind="ghost" icon={r.open ? Lock : Unlock} onClick={() => run(async () => { await post(`/feedback/rounds/${r.id}/close`); q.reload(); }, r.open ? "Feedback closed" : "Feedback opened again")}>{r.open ? "Close" : "Reopen"}</Button><Button small kind="ghost" icon={Trash2} aria-label={`Delete ${r.title}`} onClick={() => ask({ title: `Delete "${r.title}"?`, body: `Its ${plural(r.answers, "answer")} will be deleted too. This can't be undone.`, confirm: "Delete", danger: true }, async () => { await del(`/feedback/rounds/${r.id}`); q.reload(); })} /></span> },
    ]} /></Card> : <Card><Empty title="No teacher feedback yet" icon={Star}>Start a round and every student is asked to rate their teachers.</Empty></Card>}</Load>
    {make && <StartFeedback onClose={() => setMake(false)} onDone={() => q.reload()} />}</>;
}
function StartFeedback({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const month = new Date().toLocaleString("en-IN", { month: "long", year: "numeric" }), [title, setTitle] = useState(`Teacher feedback, ${month}`), [closes, setCloses] = useState(""), [show, setShow] = useState(true), [qs, setQs] = useState<Q[]>([]), [busy, setBusy] = useState(false), { toast } = useFeedback();
  useEffect(() => { get("/feedback/questions").then((r) => setQs(r.items)).catch(() => {}); }, []);
  const set = (i: number, v: Partial<Q>) => setQs(qs.map((q, j) => (j === i ? { ...q, ...v } : q)));
  const send = async () => { setBusy(true); try { const r = await post("/feedback/rounds", { title, questions: qs.map((q, i) => ({ ...q, id: q.id || `q${i + 1}` })), closesAt: closes ? new Date(closes).toISOString() : null, showTeachers: show }); toast(`Feedback started. ${plural(r.students, "student")} were asked.`); onDone(); onClose(); } catch (e) { toast((e as Error).message, true); } setBusy(false); };
  return <Modal wide title="Start teacher feedback" onClose={onClose} footer={<><Button kind="secondary" onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={title.trim().length < 3 || !qs.some((q) => q.kind === "SCALE" && q.label.trim().length >= 3)} onClick={send}>Start and tell students</Button></>}>
    <div className="space-y-4"><label className="block"><span className="mb-1 block font-semibold">Title</span><input className="input w-full" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="block"><span className="mb-1 block font-semibold">Closes <span className="font-normal text-ink-3">(optional)</span></span><input type="datetime-local" className="input w-full sm:w-72" value={closes} onChange={(e) => setCloses(e.target.value)} /></label>
      <label className="flex items-start gap-3"><input type="checkbox" className="mt-0.5 size-5 accent-[var(--brand)]" checked={show} onChange={(e) => setShow(e.target.checked)} /><span><b>Teachers see their own results after it closes</b><span className="block text-sm text-ink-2">Only averages and written answers, and only when at least 3 students answered.</span></span></label>
      <div><span className="mb-2 block font-semibold">Questions</span><ul className="space-y-2">{qs.map((q, i) => <li key={i} className="well flex flex-wrap items-center gap-3 rounded-xl p-3"><input aria-label={`Question ${i + 1}`} className="input min-w-0 flex-1 basis-64" value={q.label} onChange={(e) => set(i, { label: e.target.value })} /><select aria-label="Answer type" className="input w-40" value={q.kind} onChange={(e) => set(i, { kind: e.target.value as Q["kind"] })}><option value="SCALE">Rating 1 to 5</option><option value="TEXT">Written answer</option></select><label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--brand)]" checked={q.required} onChange={(e) => set(i, { required: e.target.checked })} />Must answer</label><Button small kind="ghost" icon={Trash2} aria-label={`Remove question ${i + 1}`} onClick={() => setQs(qs.filter((_, j) => j !== i))} /></li>)}</ul>
        <Button small kind="secondary" icon={Plus} className="mt-2" onClick={() => setQs([...qs, { id: `q${Date.now() % 100000}`, label: "", kind: "SCALE", required: true }])}>Add a question</Button></div></div></Modal>;
}
export function FeedbackResults({ id }: { id: string }) {
  const q = useApi(`/feedback/rounds/${id}`), [pick, setPick] = useState<string | null>(null), { run } = useFeedback(), router = useRouter();
  return <Load q={q} rows={6}>{(d) => { const r = d.round, t = d.teachers.find((x: any) => x.id === pick) ?? null; return <>
    <PageHeader title={r.title} about={`Ratings from 1 (poor) to 5 (excellent). ${plural(d.students, "student")} gave ${plural(d.answers, "answer")}. No names are stored.`}><Button kind="secondary" icon={Download} onClick={() => run(() => download(`/feedback/rounds/${id}/download`))}>Download</Button><Button kind="secondary" icon={r.showTeachers ? EyeOff : Eye} onClick={() => run(async () => { await patch(`/feedback/rounds/${id}`, { showTeachers: !r.showTeachers }); q.reload(); }, r.showTeachers ? "Teachers won't see their results" : "Teachers will see their own results once it closes")}>{r.showTeachers ? "Hide from teachers" : "Share with teachers"}</Button><Button kind="secondary" icon={r.open ? Lock : Unlock} onClick={() => run(async () => { await post(`/feedback/rounds/${id}/close`); q.reload(); }, r.open ? "Feedback closed" : "Feedback opened again")}>{r.open ? "Close now" : "Reopen"}</Button></PageHeader>
    {r.open && <Note>Still open{r.closesAt ? ` until ${dateTime(r.closesAt)}` : ""}. Numbers change as students answer.</Note>}
    <Card className="mt-5" title="Teachers" flush><Table rows={d.teachers} onRow={(x: any) => { setPick(x.id); setTimeout(() => document.getElementById("teacher-detail")?.scrollIntoView({ behavior: "smooth" }), 50); }} empty={<Empty title="No answers yet" icon={Star}>Results appear as students answer.</Empty>} columns={[
      { key: "name", label: "Teacher", sort: (x: any) => x.name, render: (x: any) => <b className={cx(pick === x.id && "text-brand-ink")}>{x.name}</b> },
      { key: "responses", label: "Answers", align: "right", sort: (x: any) => x.responses },
      { key: "average", label: "Average rating", sort: (x: any) => x.average, render: (x: any) => <div className="min-w-48"><OutOf5 value={x.average} label={`${x.name} overall`} /></div> },
      { key: "comments", label: "Written answers", render: (x: any) => x.comments.length || "None" },
    ]} /></Card>
    <div id="teacher-detail" className="mt-5 scroll-mt-20">{t ? <Card title={t.name} action={<span className="text-sm text-ink-2">{plural(t.responses, "answer")}</span>}><Summary s={t} /><p className="mt-5 text-sm text-ink-2">By group: {t.groups.map((g: any) => `${g.name} (${g.responses ?? "fewer than 3"})`).join(", ")}</p></Card> : d.teachers.length > 0 && <Note>Choose a teacher to see each question and what students wrote.</Note>}</div>
    <p className="mt-5"><Button kind="ghost" onClick={() => router.push("/admin/feedback")}>Back to all feedback</Button></p></>; }}</Load>;
}

// ── Students ──
export function GiveFeedback() {
  const q = useApi("/feedback/mine"), [open, setOpen] = useState<{ round: any; item: any } | null>(null);
  return <><PageHeader title="Teacher feedback" about="Rate each of your teachers. Your name is never stored with your answers, and teachers only see averages." />
    <Load q={q}>{(d) => d.items.length ? <div className="space-y-5">{d.items.map((r: any) => { const left = r.items.filter((x: any) => !x.done).length; return <Card key={r.id} title={r.title} action={<span className="text-sm text-ink-2">{left ? `${left} left` : "All done, thank you"}{r.closesAt ? `. Closes ${dateTime(r.closesAt)}` : ""}</span>}>
      {r.items.length ? <ul className="divide-y divide-line">{r.items.map((x: any) => <li key={x.groupId + x.teacherId} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"><span className="min-w-0 flex-1 basis-56"><b className="block">{x.teacher}</b><span className="text-sm text-ink-2">{x.group}</span></span>{x.done ? <Badge tone="good">Sent</Badge> : <Button small kind="primary" icon={Star} onClick={() => setOpen({ round: r, item: x })}>Give feedback</Button>}</li>)}</ul> : <Empty title="You have no teachers listed this term" icon={Star} />}</Card>; })}</div> : <Card><Empty title="No feedback is open right now" icon={Star}>You'll get a notification when the college asks for it.</Empty></Card>}</Load>
    {open && <Rate round={open.round} item={open.item} onClose={() => setOpen(null)} onDone={() => q.reload()} />}</>;
}
function Rate({ round, item, onClose, onDone }: { round: any; item: any; onClose: () => void; onDone: () => void }) {
  const [a, setA] = useState<Record<string, number | string>>({}), [busy, setBusy] = useState(false), { toast } = useFeedback(), qs: Q[] = round.questions;
  const ready = qs.every((q) => !q.required || (q.kind === "SCALE" ? typeof a[q.id] === "number" : String(a[q.id] ?? "").trim()));
  const send = async () => { setBusy(true); try { await post(`/feedback/rounds/${round.id}/answer`, { groupId: item.groupId, teacherId: item.teacherId, answers: a }); toast(`Feedback for ${item.teacher} sent`); onDone(); onClose(); } catch (e) { toast((e as Error).message, true); } setBusy(false); };
  return <Modal title={`Feedback for ${item.teacher}`} onClose={onClose} footer={<><Button kind="secondary" onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!ready} onClick={send}>Send feedback</Button></>}>
    <p className="mb-4 text-sm text-ink-2">{item.group}. You can send this once. Your name isn't stored with it.</p>
    <div className="space-y-5">{qs.map((q) => <fieldset key={q.id}><legend className="mb-2 font-semibold">{q.label}{!q.required && <span className="font-normal text-ink-3"> (optional)</span>}</legend>
      {q.kind === "SCALE" ? <div role="radiogroup" aria-label={q.label} className="grid grid-cols-5 gap-1.5">{WORDS.map((w, i) => <button key={w} type="button" role="radio" aria-label={`${i + 1}, ${w}`} aria-checked={a[q.id] === i + 1} onClick={() => setA({ ...a, [q.id]: i + 1 })} className={cx("flex min-h-14 flex-col items-center justify-center rounded-xl border px-1 text-center", a[q.id] === i + 1 ? "key border-brand text-brand-ink" : "border-line text-ink-2 hover:border-line-strong")}><b className="text-lg leading-none">{i + 1}</b><span className="mt-1 text-[11px] leading-tight">{w}</span></button>)}</div>
        : <textarea className="input min-h-24 w-full" maxLength={1000} value={String(a[q.id] ?? "")} onChange={(e) => setA({ ...a, [q.id]: e.target.value })} />}</fieldset>)}</div></Modal>;
}

// ── Teachers ──
export function MyFeedbackResults() {
  const q = useApi("/feedback/teacher");
  return <><PageHeader title="My feedback" about="What students said about your classes, when the Admin shares it. Only averages and written answers; never names." />
    <Load q={q}>{(d) => d.items.length ? <div className="space-y-5">{d.items.map((r: any) => <Card key={r.id} title={r.title} action={<span className="text-sm text-ink-2">{plural(r.responses, "answer")}</span>}>{r.tooFew ? <Note>Only {plural(r.responses, "student")} answered. Results show from {d.min} answers, so nobody can be identified.</Note> : <><div className="mb-5 max-w-md"><span className="mb-1 block text-sm font-semibold">Average of all ratings</span><OutOf5 value={r.average} label="Average of all ratings" /></div><Summary s={r} /></>}</Card>)}</div> : <Card><Empty title="No results shared with you yet" icon={Star}>When the Admin shares a feedback round after it closes, your results show here.</Empty></Card>}</Load></>;
}
