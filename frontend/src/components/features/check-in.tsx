"use client";
import { Camera, CheckCircle2, Clock, MapPin, ShieldCheck, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useSession } from "@/contexts/session";
import { useApi } from "@/hooks/useApi";
import { post, type ApiError } from "@/services/api";
import { createDevice, deviceName, deviceSupported, loadDevice, sign } from "@/utils/device";
import { Button, Card, LinkButton, Load, Note, PageHeader } from "../ui";
import { RegisterInApp } from "../phone";
import { PasswordInput } from "./auth";

type Device = Awaited<ReturnType<typeof createDevice>>;
type Barcode = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
/** Reads the code from a Campus Connect QR. Anything else is ignored. */
const tokenFrom = (s: string) => { try { const u = new URL(s); return u.pathname === "/student/check-in" ? new URLSearchParams(u.hash.slice(1)).get("t") : null; } catch { return null; } };

type Where = { state: "asking" | "ready" | "off"; at?: { lat: number; lng: number; accuracy: number } };
/**
 * Starts finding the phone's location as soon as the screen opens, so scanning never waits for it. Students can
 * refuse: they still check in, and the teacher only sees that it wasn't shared.
 */
function useWhere(on: boolean) {
  const [w, set] = useState<Where>({ state: "asking" }), now = useRef<Where["at"]>(undefined);
  useEffect(() => {
    if (!on) return; if (!("geolocation" in navigator)) return set({ state: "off" });
    const id = navigator.geolocation.watchPosition(({ coords: c }) => { const at = { lat: c.latitude, lng: c.longitude, accuracy: Math.round(c.accuracy) }; if (!now.current || at.accuracy <= now.current.accuracy * 1.5) now.current = at; set({ state: "ready", at: now.current }); }, () => { if (!now.current) set({ state: "off" }); }, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 15_000 });
    return () => navigator.geolocation.clearWatch(id);
  }, [on]);
  /** The best position so far, waiting at most three seconds for a first one. */
  const best = useCallback(async () => { for (let i = 0; i < 12 && !now.current; i++) await new Promise((r) => setTimeout(r, 250)); return now.current ?? null; }, []);
  return { ...w, best };
}

export function CheckIn() {
  const { me } = useSession(), mine = useApi("/devices/mine"), [device, setDevice] = useState<Device | null | undefined>(undefined), [state, setState] = useState<{ done?: { className: string; status: string }; error?: ApiError; busy?: boolean }>({}), token = useRef<string | null>(null);
  const [arrived, setArrived] = useState(0);
  // The link can open a new page or arrive in one that is already showing this screen.
  useEffect(() => { const take = () => { const t = tokenFrom(location.href); if (t) { token.current = t; history.replaceState(null, "", location.pathname); setArrived((n) => n + 1); } }; take(); addEventListener("hashchange", take); return () => removeEventListener("hashchange", take); }, []);
  useEffect(() => { void (deviceSupported() ? loadDevice(me.id).then((d) => setDevice(d ?? null)) : setDevice(null)); }, [me.id]);
  const status = device && mine.data?.items.find((d: any) => d.thumbprint === device.thumbprint)?.status;
  const place = useWhere(status === "APPROVED");
  const { best } = place, checkIn = useCallback(async (t: string) => { if (!device) return; setState({ busy: true }); try { const c = await post("/attendance/scan", { token: t, device: device.thumbprint }); const r = await post("/attendance/check-in", { challengeId: c.challengeId, signature: await sign(device, `${c.challengeId}.${c.nonce}.${c.sessionId}`), position: place.state === "off" ? null : await best() }); setState({ done: r }); navigator.vibrate?.(80); } catch (e) { setState({ error: e as ApiError }); } }, [device, best, place.state]);
  // Opened from the phone's own camera: the code came with the link, so finish straight away.
  useEffect(() => { if (status === "APPROVED" && token.current) { const t = token.current; token.current = null; void checkIn(t); } }, [status, checkIn, arrived]);
  if (!deviceSupported() && device !== undefined) return <><PageHeader title="Check in" /><Note tone="warn">This browser can't be used for attendance here. Open Campus Connect at its https:// address in an up-to-date Chrome, Safari, Edge or Firefox, and not in a private window.</Note></>;
  return <div className="mx-auto max-w-lg"><PageHeader title="Check in" about="Scan the code on your teacher's screen." />
    <Load q={mine}>{() => state.done ? <Card><div role="status" className="grid justify-items-center gap-3 py-8 text-center"><CheckCircle2 className="size-16 text-good" /><p className="text-2xl font-extrabold">You're checked in</p><p className="text-ink-2">{state.done.className}{state.done.status === "LATE" && ", marked late"}</p><LinkButton href="/student/attendance">See my attendance</LinkButton></div></Card>
      : device === undefined ? null : !status || status === "REVOKED" ? <RegisterInApp><Register first={!mine.data.items.length} onDone={(d) => { setDevice(d); mine.reload(); }} /></RegisterInApp>
      : status === "PENDING" ? <Card><div className="grid justify-items-center gap-3 py-8 text-center"><Clock className="size-12 text-warn" /><p className="text-lg font-bold">This device is waiting for approval</p><p className="text-ink-2">You already had a registered phone, so your teacher approves this one. Show it to them in class, or ask them to mark you by hand today.</p><Button kind="secondary" onClick={mine.reload}>Check again</Button></div></Card>
      : <>{state.error && <Note tone="bad">{state.error.message}</Note>}<Scanner busy={!!state.busy} onCode={checkIn} /><p className="mt-5 flex items-start gap-2 px-1 text-sm text-ink-2"><MapPin className="mt-0.5 size-4 shrink-0" />{place.state === "ready" ? "Your location is used only for this check-in. It is deleted when the class ends." : place.state === "asking" ? "Tap Allow if your phone asks for your location. It is used only for this check-in." : "Your location isn't shared. You can still check in, and your teacher will see that it's off."}</p></>}</Load></div>;
}
function Register({ first, onDone }: { first: boolean; onDone: (d: Device) => void }) {
  const { me } = useSession(), [password, setPassword] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const go = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setError(null); try { const d = (await loadDevice(me.id)) ?? (await createDevice(me.id)), { challenge } = await post("/devices/challenge"); await post("/devices", { label: deviceName(), publicKey: d.publicKey, password, challenge, signature: await sign(d, challenge) }).catch(async (x: ApiError) => { throw x; }); onDone(d); } catch (x) { setError((x as Error).message); } setBusy(false); };
  return <Card><Smartphone className="mb-3 size-10 text-brand-ink" /><h2 className="text-xl font-bold">Register this device</h2><p className="mb-5 mt-1 text-ink-2">{first ? "You do this once. Afterwards only this device can check you in, so nobody can do it for you." : "You already have a registered device. Your teacher approves this one, and then it replaces the old one."}</p><form onSubmit={go} className="space-y-4">{error && <Note tone="bad">{error}</Note>}<PasswordInput id="device-password" label="Confirm your password" value={password} onChange={setPassword} autoComplete="current-password" /><Button type="submit" busy={busy} icon={ShieldCheck} className="w-full">Register {deviceName()}</Button></form></Card>;
}
function Scanner({ busy, onCode }: { busy: boolean; onCode: (t: string) => void }) {
  const video = useRef<HTMLVideoElement>(null), [on, setOn] = useState(false), [problem, setProblem] = useState<string | null>(null), last = useRef("");
  useEffect(() => {
    if (!on) return; let stop = false, stream: MediaStream | undefined, timer: ReturnType<typeof setTimeout>;
    void (async () => {
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); } catch (e) { setProblem((e as Error).name === "NotAllowedError" ? "Camera access is blocked. Allow it in your browser's settings, or scan the code with your phone's own camera app." : "No camera was found. Scan the code with your phone's own camera app instead."); setOn(false); return; }
      if (stop) return stream.getTracks().forEach((t) => t.stop());
      const v = video.current!; v.srcObject = stream; await v.play().catch(() => {});
      const BD = (globalThis as { BarcodeDetector?: new (o: object) => Barcode }).BarcodeDetector, native = BD ? new BD({ formats: ["qr_code"] }) : null, jsqr = (await import("jsqr")).default, canvas = document.createElement("canvas"), g = canvas.getContext("2d", { willReadFrequently: true })!;
      const read = async () => { if (native) { const r = await native.detect(v).catch(() => null); if (r) return r[0]?.rawValue; } const w = 640, h = Math.round((v.videoHeight / v.videoWidth) * w) || 480; canvas.width = w; canvas.height = h; g.drawImage(v, 0, 0, w, h); return jsqr(g.getImageData(0, 0, w, h).data, w, h)?.data; };
      const loop = async () => { if (stop) return; const t = v.readyState >= 2 ? tokenFrom((await read()) ?? "") : null; if (t && t !== last.current) { last.current = t; setOn(false); onCode(t); return; } timer = setTimeout(loop, 180); };
      void loop();
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [on, onCode]);
  return <Card>{problem && <Note tone="warn">{problem}</Note>}<div className="relative grid aspect-square place-items-center overflow-hidden rounded-2xl bg-sunken">{on ? <><video ref={video} playsInline muted className="absolute inset-0 size-full object-cover" /><span aria-hidden className="relative size-3/5 rounded-3xl border-4 border-white/90 shadow-[0_0_0_9999px_rgba(18,12,42,.45)]" /></> : busy ? <p role="status" className="font-semibold">Checking you in…</p> : <div className="grid justify-items-center gap-4 p-6 text-center"><Camera className="size-12 text-brand-ink" /><Button onClick={() => { setProblem(null); setOn(true); }}>Open the camera</Button></div>}</div><p className="mt-4 text-sm text-ink-2">You can also scan the code with your phone's camera app and open the link it shows.</p></Card>;
}
