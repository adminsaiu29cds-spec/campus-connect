"use client";
import { CheckCircle2, XCircle } from "lucide-react";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Button, Modal, Note } from "@/components/ui";
import type { ApiError } from "@/services/api";

interface Ask { title: string; body?: ReactNode; confirm: string; danger?: boolean; reason?: string | true; optionalReason?: boolean }
interface Ctx { toast: (m: string, bad?: boolean) => void; ask: (a: Ask, run: (reason: string) => Promise<unknown>) => void; run: (fn: () => Promise<unknown>, done?: string) => Promise<boolean> }
const C = createContext<Ctx>(null!);
export const useFeedback = () => useContext(C);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; m: string; bad?: boolean }[]>([]), n = useRef(0);
  const [q, setQ] = useState<{ a: Ask; run: (r: string) => Promise<unknown> } | null>(null);
  const toast = useCallback((m: string, bad?: boolean) => { const id = ++n.current; setToasts((t) => [...t.slice(-2), { id, m, bad }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), bad ? 9000 : 4500); }, []);
  const ask = useCallback((a: Ask, run: (r: string) => Promise<unknown>) => setQ({ a, run }), []);
  const run = useCallback(async (fn: () => Promise<unknown>, done?: string) => { try { await fn(); if (done) toast(done); return true; } catch (e) { toast((e as Error).message, true); return false; } }, [toast]);
  return <C.Provider value={{ toast, ask, run }}>{children}{q && <Dialog key={q.a.title} {...q} close={() => setQ(null)} />}
    <div aria-live="polite" className="pointer-events-none fixed inset-x-3 top-[4.5rem] z-[100] grid justify-items-center gap-2 sm:left-auto sm:right-6 sm:justify-items-end">{toasts.map((t) => <div key={t.id} role={t.bad ? "alert" : "status"} className="pointer-events-auto flex max-w-md items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium shadow-xl">{t.bad ? <XCircle className="size-5 shrink-0 text-bad" /> : <CheckCircle2 className="size-5 shrink-0 text-good" />}<span>{t.m}</span></div>)}</div></C.Provider>;
}
function Dialog({ a, run, close }: { a: Ask; run: (r: string) => Promise<unknown>; close: () => void }) {
  const [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<ApiError | null>(null);
  const go = async () => { setBusy(true); setErr(null); try { await run(reason.trim()); close(); } catch (e) { setErr(e as ApiError); setBusy(false); } };
  return <Modal title={a.title} onClose={close} footer={<><Button kind="secondary" onClick={close}>Go back</Button><Button kind={a.danger ? "danger" : "primary"} busy={busy} disabled={!!a.reason && !a.optionalReason && reason.trim().length < 5} onClick={go}>{a.confirm}</Button></>}>
    {err && <Note tone="bad">{err.message}</Note>}{a.body && <div className="text-ink-2">{a.body}</div>}
    {a.reason && <label className="mt-4 block"><span className="mb-1.5 block text-sm font-semibold">{a.reason === true ? "Reason" : a.reason}{a.optionalReason && <span className="font-normal text-ink-3"> (optional)</span>}</span><textarea autoFocus className="input min-h-24" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></label>}
  </Modal>;
}
