import { get, post } from "@/services/api";
import { deviceName } from "./device";

/** What this phone or browser can do about installing the app. */
export type Way = "installed" | "button" | "iphone" | "android" | "inside" | "none";
type Prompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const w = () => window as Window & { __install?: Prompt | null };
export const isIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isInstalled = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
export function way(): Way {
  const ua = navigator.userAgent; if (isInstalled()) return "installed"; if (w().__install) return "button";
  if (/FBAN|FBAV|Instagram|WhatsApp|Snapchat|; wv\)/.test(ua)) return "inside"; // opened inside another app, which can't install anything
  return isIphone() ? "iphone" : /Android/.test(ua) ? "android" : "none";
}
export async function install() { const p = w().__install; if (!p) return false; await p.prompt(); const r = await p.userChoice; w().__install = null; dispatchEvent(new Event("install-changed")); return r.outcome === "accepted"; }

// ── Notifications ──
const flag = (user: string) => `notify:${user}`, bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export type Bell = "on" | "off" | "blocked" | "unsupported";
export const canNotify = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export async function bell(): Promise<Bell> { if (!canNotify()) return "unsupported"; if (Notification.permission === "denied") return "blocked"; const r = await navigator.serviceWorker.getRegistration(); return Notification.permission === "granted" && (await r?.pushManager.getSubscription()) ? "on" : "off"; }
async function subscribe(user: string) {
  const reg = await navigator.serviceWorker.ready, { key } = await get<{ key: string }>("/notifications/push"), want = bytes(key); let s = await reg.pushManager.getSubscription();
  // The college may have moved to a new server with a new key; an old subscription would stay silent for ever.
  if (s?.options.applicationServerKey && new Uint8Array(s.options.applicationServerKey).join() !== want.join()) { await s.unsubscribe(); s = null; }
  s ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want }); const j = s.toJSON();
  await post("/notifications/push", { endpoint: j.endpoint, keys: j.keys, label: deviceName().slice(0, 80) }); try { localStorage.setItem(flag(user), "1"); } catch {}
}
/** Must be called straight from a tap: phones refuse to ask otherwise. */
export async function bellOn(user: string) { if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for Campus Connect. Allow them in your phone's settings, then try again."); await subscribe(user); }
/** Signing out stops this phone getting the messages, so the next person on it never sees them. */
export async function bellOff(user?: string) { if (!canNotify()) return; const s = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription(); if (s) { await post("/notifications/push/off", { endpoint: s.endpoint }).catch(() => {}); await s.unsubscribe().catch(() => {}); } if (user) try { localStorage.removeItem(flag(user)); } catch {} }
/** Someone who turned them on here before gets them again after signing back in. */
export async function bellAgain(user: string) { try { if (canNotify() && Notification.permission === "granted" && localStorage.getItem(flag(user))) await subscribe(user); } catch {} }
