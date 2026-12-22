"use client";
import { Send, X, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useApi } from "@/hooks/useApi";
import { post } from "@/services/api";
import { cx } from "@/utils/format";

interface Msg { mine?: boolean; text: string; items?: string[]; link?: { label: string; href: string } }
export function Assistant({ lifted, icon: I }: { lifted: boolean; icon: LucideIcon }) {
  const [open, setOpen] = useState(false), [msgs, set] = useState<Msg[]>([]), [text, setText] = useState(""), [busy, setBusy] = useState(false), end = useRef<HTMLDivElement>(null), q = useApi<{ questions: string[] }>(open ? "/chatbot" : null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [msgs, open]);
  const ask = async (m: string) => { if (!m.trim() || busy) return; set((x) => [...x, { mine: true, text: m }]); setText(""); setBusy(true); try { const r = await post<Msg>("/chatbot", { message: m }); set((x) => [...x, r]); } catch (e) { set((x) => [...x, { text: (e as Error).message }]); } setBusy(false); };
  const questions = q.data?.questions ?? [];
  return <div className={cx("no-print fixed right-4 z-40 sm:right-6", lifted ? "bottom-20 lg:bottom-6" : "bottom-4 sm:bottom-6")}>
    {open ? <section aria-label="College assistant" className="card flex h-[min(560px,75dvh)] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden shadow-2xl"><header className="flex items-center justify-between bg-brand py-2 pl-4 pr-2 text-on-brand"><span><b className="block">College assistant</b><span className="text-xs">Answers from your own records</span></span><button type="button" aria-label="Close assistant" onClick={() => setOpen(false)} className="grid size-11 place-items-center rounded-xl hover:bg-white/15"><X className="size-5" /></button></header>
      <div aria-live="polite" className="flex-1 space-y-3 overflow-y-auto p-4">{!msgs.length && <p className="text-ink-2">What would you like to know?</p>}{msgs.map((m, i) => <div key={i} className={cx("max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[15px]", m.mine ? "ml-auto w-fit bg-brand text-on-brand" : "bg-sunken")}><p>{m.text}</p>{!!m.items?.length && <ul className="mt-2 space-y-1.5 text-sm">{m.items.map((x) => <li key={x}>{questions.includes(x) ? <button type="button" className="text-left font-semibold text-brand-ink underline-offset-2 hover:underline" onClick={() => ask(x)}>{x}</button> : x}</li>)}</ul>}{m.link && <Link href={m.link.href} className="mt-2 inline-block text-sm font-semibold text-brand-ink underline underline-offset-2">{m.link.label}</Link>}</div>)}
        {!msgs.length && <div className="flex flex-wrap gap-2">{questions.map((x) => <button type="button" key={x} onClick={() => ask(x)} className="rounded-full border border-line-strong px-3 py-1.5 text-left text-sm font-medium hover:bg-brand-soft">{x}</button>)}</div>}<div ref={end} /></div>
      <form className="flex gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); void ask(text); }}><input className="input" aria-label="Your question" placeholder="Type a question" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} /><button type="submit" aria-label="Send" disabled={busy || !text.trim()} className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand text-on-brand disabled:opacity-50"><Send className="size-4" /></button></form></section>
      : <button type="button" aria-label="Open the college assistant" onClick={() => setOpen(true)} className="grid size-14 place-items-center rounded-full key key-brand text-on-brand"><I className="size-6" /></button>}</div>;
}
