"use client";
import { Laptop, LogOut, Smartphone } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useFeedback } from "@/contexts/feedback";
import { useSession } from "@/contexts/session";
import { useApi } from "@/hooks/useApi";
import { post } from "@/services/api";
import { ago, browserName, date, dateTime } from "@/utils/format";
import { Badge, Button, Card, Empty, Load, Note, PageHeader, Status } from "../ui";
import { BellSetting } from "../phone";
import { PasswordInput, RULES } from "./auth";

export function AccountScreen() {
  const { me, reload } = useSession(), { run } = useFeedback();
  return <><PageHeader title="Account and security" about={me.student?.prn ?? me.email} /><div className="grid items-start gap-5 xl:grid-cols-2"><Password /><div className="space-y-5"><Sessions />{me.studentId && <Devices />}
    <Card title="Notifications"><BellSetting /><label className="mt-4 flex gap-3"><input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" checked={me.emailNotifications} onChange={(e) => { const emailNotifications = e.target.checked; void run(async () => { await post("/auth/preferences", { emailNotifications }); reload(); }, "Saved"); }} /><span><span className="font-semibold">Also send my notifications by email</span><span className="block text-sm text-ink-2">{!me.emailAvailable ? "The college hasn't set up email yet, so nothing is sent for now." : me.email ? `They go to ${me.email}.` : "There is no email address on your account. Ask the college office to add one."} You always see everything inside Campus Connect.</span></span></label></Card></div></div></>;
}
function Password() {
  const none = { current: "", next: "", again: "" }, [f, set] = useState(none), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), { toast } = useFeedback();
  const submit = async (e: FormEvent) => { e.preventDefault(); if (f.next !== f.again) return setError("The two new passwords don't match."); setBusy(true); setError(null); try { await post("/auth/password", { current: f.current, next: f.next }); set(none); toast("Password changed. Other devices have been signed out."); } catch (x) { setError((x as Error).message); } setBusy(false); };
  return <Card title="Change password"><form className="space-y-4" onSubmit={submit}>{error && <Note tone="bad">{error}</Note>}<PasswordInput id="current" label="Current password" value={f.current} onChange={(current) => set({ ...f, current })} autoComplete="current-password" /><PasswordInput id="next" label="New password" value={f.next} onChange={(next) => set({ ...f, next })} autoComplete="new-password" help={RULES} /><PasswordInput id="again" label="New password again" value={f.again} onChange={(again) => set({ ...f, again })} autoComplete="new-password" /><Button type="submit" busy={busy} disabled={!f.current || !f.next || !f.again}>Change password</Button></form></Card>;
}
function Sessions() {
  const q = useApi("/auth/sessions"), { run } = useFeedback(), end = (id: string, m: string) => run(async () => { await post(`/auth/sessions/${id}/revoke`); q.reload(); }, m);
  return <Card title="Where you're signed in" action={(q.data?.items.length ?? 0) > 1 && <Button small kind="secondary" icon={LogOut} onClick={() => end("others", "Signed out everywhere else")}>Sign out everywhere else</Button>}><Load q={q}>{(d) => <ul className="divide-y divide-line">{d.items.map((s: any) => <li key={s.id} className="flex items-center gap-4 py-3 first:pt-0"><Laptop className="size-5 shrink-0 text-ink-3" /><div className="min-w-0 flex-1"><b>{browserName(s.userAgent)}</b><p className="text-sm text-ink-2">{s.current ? `Signed in ${dateTime(s.createdAt)}` : `Last used ${ago(s.lastSeenAt)}`}</p></div>{s.current ? <Badge tone="good">This device</Badge> : <Button small kind="ghost" onClick={() => end(s.id, "Signed out")}>Sign out</Button>}</li>)}</ul>}</Load></Card>;
}
function Devices() {
  const q = useApi("/devices/mine"), { ask, toast } = useFeedback();
  return <Card title="Attendance devices"><Load q={q}>{(d) => { const live = d.items.filter((x: any) => x.status !== "REVOKED"); return live.length ? <ul className="divide-y divide-line">{live.map((x: any) => <li key={x.id} className="flex flex-wrap items-center gap-4 py-3 first:pt-0"><Smartphone className="size-5 shrink-0 text-ink-3" /><div className="min-w-0 flex-1"><b>{x.label}</b><p className="text-sm text-ink-2">{x.lastUsedAt ? `Last used ${ago(x.lastUsedAt)}` : `Added ${date(x.createdAt)}`}</p></div><Status value={x.status} label={x.status === "PENDING" ? "Waiting for approval" : undefined} /><Button small kind="ghost" onClick={() => ask({ title: `Remove "${x.label}"?`, body: "Do this if you lost or sold it. It can't mark your attendance any more, and your next device may need the college's approval.", confirm: "Remove", danger: true }, async () => { await post(`/devices/mine/${x.id}/remove`); toast("Device removed"); q.reload(); })}>Remove</Button></li>)}</ul> : <Empty title="No device registered" icon={Smartphone}>You register one the first time you check in to a class.</Empty>; }}</Load></Card>;
}
