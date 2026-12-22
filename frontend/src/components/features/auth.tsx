"use client";
import { Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { homeOf, type Me } from "@/contexts/session";
import { InstallButton } from "@/components/phone";
import { AuthFrame } from "@/layouts/AuthFrame";
import { get, post, type ApiError } from "@/services/api";
import { solve } from "@/utils/proof";
import { Button, Note } from "../ui";

export function PasswordInput({ id, label, value, onChange, autoComplete, help }: { id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string; help?: string }) {
  const [show, setShow] = useState(false);
  return <div><label htmlFor={id} className="mb-1.5 block text-sm font-semibold">{label}</label><div className="relative"><input id={id} type={show ? "text" : "password"} className="input pr-12!" required autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={help ? `${id}-help` : undefined} /><button type="button" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)} className="absolute right-0 top-0 grid size-11 place-items-center text-ink-3 hover:text-ink">{show ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}</button></div>{help && <p id={`${id}-help`} className="mt-1 text-sm text-ink-2">{help}</p>}</div>;
}
export const RULES = "At least 10 characters, with a letter and a number. Leave out your name and PRN.";
/** Only paths inside this site, so a crafted link can't send someone elsewhere after signing in. */
const nextPath = () => { const n = new URLSearchParams(location.search).get("next"); return n && /^\/(?![/\\])/.test(n) && !n.startsWith("/login") ? n : null; };

export function Login() {
  const [login, setLogin] = useState(""), [password, setPassword] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [forgot, setForgot] = useState(false), [sent, setSent] = useState<boolean | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      if (forgot) { setSent((await post<{ emailAvailable: boolean }>("/auth/forgot", { login })).emailAvailable); setBusy(false); return; }
      type Done = { mustChangePassword: boolean }; const r = await post<Done>("/auth/login", { login, password }).catch(async (x: ApiError) => { if (x.code !== "PROOF_REQUIRED") throw x; return post<Done>("/auth/login", { login, password, proof: await solve(x.details as { challenge: string; bits: number }) }); });
      location.assign(r.mustChangePassword ? "/login/new-password" : nextPath() ?? homeOf((await get<Me>("/auth/me")).roles));
    } catch (x) { setError((x as ApiError).message); setBusy(false); }
  };
  if (forgot) return <AuthFrame title="Set your password" about="Use this the first time you sign in, or if you forgot your password. Enter your PRN or college email.">
    {sent === null ? <form onSubmit={submit} className="space-y-4">{error && <Note tone="bad">{error}</Note>}<div><label htmlFor="login" className="mb-1.5 block text-sm font-semibold">PRN or college email</label><input id="login" className="input" required autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} /></div><Button type="submit" busy={busy} className="w-full">Send me a link</Button></form>
      : sent ? <Note tone="good">If that account has a college email, a link is on its way. Check your college mail, and its spam folder. It works once, for one hour.</Note> : <Note tone="warn">Email isn't set up yet. Ask the college office for a temporary password.</Note>}
    <button type="button" className="mt-4 min-h-11 font-semibold text-brand-ink hover:underline" onClick={() => { setForgot(false); setSent(null); setError(null); }}>Back to sign in</button></AuthFrame>;
  return <AuthFrame title="Sign in" about="Students use their PRN. Staff use their college email."><form onSubmit={submit} className="space-y-4">{error && <Note tone="bad">{error}</Note>}
    <div><label htmlFor="login" className="mb-1.5 block text-sm font-semibold">PRN or college email</label><input id="login" className="input" required autoFocus autoCapitalize="none" autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} /></div>
    <PasswordInput id="password" label="Password" value={password} onChange={setPassword} autoComplete="current-password" /><Button type="submit" busy={busy} className="w-full">Sign in</Button></form>
    <button type="button" className="mt-3 min-h-11 font-semibold text-brand-ink hover:underline" onClick={() => { setForgot(true); setError(null); }}>First time here, or forgot your password?</button><InstallButton className="mt-3" /></AuthFrame>;
}
export function NewPassword() {
  const [f, set] = useState({ current: "", next: "", again: "" }), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => { e.preventDefault(); if (f.next !== f.again) return setError("The two new passwords don't match."); setBusy(true); setError(null); try { await post("/auth/password", { current: f.current, next: f.next }); location.assign("/"); } catch (x) { setError((x as ApiError).message); setBusy(false); } };
  return <AuthFrame title="Choose your own password" about="Your temporary password only works until you do this."><form onSubmit={submit} className="space-y-4">{error && <Note tone="bad">{error}</Note>}<PasswordInput id="current" label="Temporary password" value={f.current} onChange={(current) => set({ ...f, current })} autoComplete="current-password" /><PasswordInput id="next" label="New password" value={f.next} onChange={(next) => set({ ...f, next })} autoComplete="new-password" help={RULES} /><PasswordInput id="again" label="New password again" value={f.again} onChange={(again) => set({ ...f, again })} autoComplete="new-password" /><Button type="submit" busy={busy} className="w-full">Save password</Button></form></AuthFrame>;
}
export function ResetPassword() {
  const [token, setToken] = useState<string | null>(null), [f, set] = useState({ next: "", again: "" }), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [done, setDone] = useState(false);
  // The token sits after the # so it never reaches server logs; it is then cleared from the address bar.
  useEffect(() => { const t = location.hash.slice(1); if (t) { setToken(t); history.replaceState(null, "", location.pathname); } else setToken((x) => x ?? ""); }, []);
  const submit = async (e: FormEvent) => { e.preventDefault(); if (f.next !== f.again) return setError("The two passwords don't match."); setBusy(true); setError(null); try { await post("/auth/reset", { token, password: f.next }); setDone(true); } catch (x) { setError((x as ApiError).message); } setBusy(false); };
  return <AuthFrame title="Choose a new password">{done ? <Note tone="good">Your password is saved.</Note> : token === "" ? <Note tone="warn">This link is incomplete. Open it again from your email.</Note> : <form onSubmit={submit} className="space-y-4">{error && <Note tone="bad">{error}</Note>}<PasswordInput id="next" label="New password" value={f.next} onChange={(next) => set({ ...f, next })} autoComplete="new-password" help={RULES} /><PasswordInput id="again" label="New password again" value={f.again} onChange={(again) => set({ ...f, again })} autoComplete="new-password" /><Button type="submit" busy={busy} className="w-full">Save password</Button></form>}<Link href="/login" className="mt-4 inline-flex min-h-11 items-center font-semibold text-brand-ink hover:underline">Go to sign in</Link></AuthFrame>;
}
