"use client";
import { useState, type ReactNode } from "react";
import type { ApiError } from "@/services/api";
import { cx } from "@/utils/format";
import { Button, Modal, Note } from "./ui";

export interface Field { name: string; label: string; type?: "text" | "email" | "password" | "number" | "date" | "time" | "datetime-local" | "textarea" | "select" | "multi" | "checkbox" | "file" | "lines"; options?: [string, string][]; required?: boolean; help?: ReactNode; half?: boolean; when?: (v: Values) => boolean; accept?: string; min?: number; max?: number; step?: string; placeholder?: string; autoComplete?: string }
export type Values = Record<string, any>;

export function Inputs({ fields, values, set, prefix = "f" }: { fields: Field[]; values: Values; set: (n: string, v: unknown) => void; prefix?: string }) {
  return <div className="grid grid-cols-2 gap-x-4 gap-y-4">{fields.filter((f) => !f.when || f.when(values)).map((f) => {
    const id = `${prefix}-${f.name}`, v = values[f.name], common = { id, name: f.name, required: f.required, "aria-describedby": f.help ? `${id}-help` : undefined };
    if (f.type === "checkbox") return <label key={f.name} className="col-span-2 flex gap-3"><input {...common} required={false} type="checkbox" checked={!!v} onChange={(e) => set(f.name, e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" /><span><span className="font-semibold">{f.label}</span>{f.help && <span id={`${id}-help`} className="block text-sm text-ink-2">{f.help}</span>}</span></label>;
    return <div key={f.name} className={cx("min-w-0", f.half ? "col-span-2 sm:col-span-1" : "col-span-2")}><label htmlFor={id} className="mb-1.5 block text-sm font-semibold">{f.label}{!f.required && <span className="font-normal text-ink-3"> (optional)</span>}</label>
      {f.type === "textarea" || f.type === "lines" ? <textarea {...common} className="input min-h-24" placeholder={f.placeholder} value={v ?? ""} onChange={(e) => set(f.name, e.target.value)} />
        : f.type === "select" ? <select {...common} className="input" value={v ?? ""} onChange={(e) => set(f.name, e.target.value)}><option value="">Choose…</option>{f.options!.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select>
        : f.type === "multi" ? <div id={id} className="max-h-56 space-y-1 overflow-y-auto rounded-xl border border-line-strong p-2">{f.options!.length ? f.options!.map(([a, b]) => <label key={a} className="flex min-h-9 items-center gap-3 rounded-lg px-2 hover:bg-sunken"><input type="checkbox" className="size-4 accent-[var(--brand)]" checked={(v ?? []).includes(a)} onChange={(e) => set(f.name, e.target.checked ? [...(v ?? []), a] : (v ?? []).filter((x: string) => x !== a))} />{b}</label>) : <p className="p-2 text-sm text-ink-3">Nothing to choose yet.</p>}</div>
        : f.type === "file" ? <input {...common} type="file" multiple accept={f.accept} className="input file:mr-3 file:rounded-lg file:border-0 file:bg-brand-soft file:px-3 file:py-1 file:font-semibold file:text-brand-ink" onChange={(e) => set(f.name, [...(e.target.files ?? [])])} />
        : <input {...common} type={f.type ?? "text"} className="input" placeholder={f.placeholder} autoComplete={f.autoComplete ?? "off"} min={f.min} max={f.max} step={f.step ?? (f.type === "number" ? "any" : undefined)} value={v ?? ""} onChange={(e) => set(f.name, f.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value)} />}
      {f.help && <p id={`${id}-help`} className="mt-1 text-sm text-ink-2">{f.help}</p>}</div>;
  })}</div>;
}
/** Splits a "one per line" box into a list. */
export const lines = (s?: string) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
/** A local date and time from a form, as the exact instant the server stores. */
export const iso = (v?: string | null) => (v ? new Date(v).toISOString() : null);
export const localInput = (v?: string | null) => { if (!v) return ""; const d = new Date(v); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };

/** A form in a dialog. When the server reports a clash that may be overridden, it asks for the reason right there. */
export function FormModal({ title, fields, initial = {}, submit = "Save", onSubmit, onClose, overridable, children, wide }: { title: string; fields: Field[] | ((v: Values) => Field[]); initial?: Values; submit?: string; onSubmit: (v: Values) => Promise<unknown>; onClose: () => void; overridable?: string[]; children?: ReactNode; wide?: boolean }) {
  const [values, setValues] = useState<Values>(initial), [busy, setBusy] = useState(false), [err, setErr] = useState<ApiError | null>(null), [reason, setReason] = useState("");
  const clash = err && overridable?.includes(err.code), fid = `form-${title.replace(/\W/g, "")}`;
  const go = async (extra: Values = {}) => { setBusy(true); try { await onSubmit({ ...values, ...extra }); onClose(); } catch (e) { setErr(e as ApiError); setBusy(false); } };
  return <Modal title={title} wide={wide} onClose={onClose} footer={<><Button kind="secondary" onClick={onClose}>Cancel</Button>{clash ? <Button kind="danger" busy={busy} disabled={reason.trim().length < 5} onClick={() => go({ override: true, reason: reason.trim() })}>Override and save</Button> : <Button type="submit" form={fid} busy={busy}>{submit}</Button>}</>}>
    <form id={fid} onSubmit={(e) => { e.preventDefault(); void go(); }}>{err && <Note tone={clash ? "warn" : "bad"}>{err.message}</Note>}{children}<Inputs prefix={fid} fields={typeof fields === "function" ? fields(values) : fields} values={values} set={(n, v) => { setValues((o) => ({ ...o, [n]: v })); if (clash) setErr(null); }} />
      {clash && <label className="mt-4 block"><span className="mb-1.5 block text-sm font-semibold">Reason for overriding</span><textarea className="input min-h-20" value={reason} onChange={(e) => setReason(e.target.value)} /><span className="mt-1 block text-sm text-ink-2">This goes in the audit log with your name.</span></label>}</form></Modal>;
}
