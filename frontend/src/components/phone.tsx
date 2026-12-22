"use client";
import { Bell, BellOff, Download, EllipsisVertical, MonitorSmartphone, Share, SquarePlus, X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useFeedback } from "@/contexts/feedback";
import { useSession } from "@/contexts/session";
import { cx } from "@/utils/format";
import { bell, bellAgain, bellOff, bellOn, install, isIphone, way, type Bell as BellState, type Way } from "@/utils/phone";
import { Button, Chip, Modal } from "./ui";

/** Starts the small worker that shows notifications and the "no connection" page. */
export function StartWorker() {
  useEffect(() => { if (!("serviceWorker" in navigator)) return; navigator.serviceWorker.register("/sw.js").catch(() => {}); const f = (e: MessageEvent) => { if (e.data === "refresh") dispatchEvent(new Event("refresh-data")); }; navigator.serviceWorker.addEventListener("message", f); return () => navigator.serviceWorker.removeEventListener("message", f); }, []);
  return null;
}
const useWay = () => { const [w, set] = useState<Way | null>(null); useEffect(() => { const f = () => set(way()); f(); addEventListener("install-changed", f); return () => removeEventListener("install-changed", f); }, []); return w; };
const Step = ({ n, icon: I, children }: { n: number; icon?: typeof Share; children: ReactNode }) => <li className="flex items-center gap-4 py-3"><span className="key-brand grid size-9 shrink-0 place-items-center rounded-xl font-extrabold text-on-brand">{n}</span><span className="flex-1">{children}</span>{I && <span className="key grid size-11 shrink-0 place-items-center rounded-xl"><I className="size-5 text-brand-ink" /></span>}</li>;

/** One tap where the phone allows it. An iPhone never lets a website install itself, so there it shows the two taps. */
export function useInstall() {
  const w = useWay(), [help, setHelp] = useState(false), { toast } = useFeedback(), go = async () => { if (w === "button") { if (await install()) toast("Installed. Open Campus Connect from your phone's apps."); } else setHelp(true); };
  const box = help && w ? <Modal title="Install Campus Connect" onClose={() => setHelp(false)} footer={<Button onClick={() => setHelp(false)}>Done</Button>}>
    {w === "iphone" ? <><ol className="divide-y divide-line"><Step n={1} icon={Share}>Tap <b>Share</b> in Safari. If you don't see it, tap <b>•••</b> first.</Step><Step n={2} icon={SquarePlus}>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</Step><Step n={3}>Open <b>Campus Connect</b> from your Home Screen and sign in there.</Step></ol><p className="mt-2 text-sm text-ink-2">Always use it from the Home Screen, because that is where your phone is registered for attendance.</p></>
      : w === "inside" ? <p>This page is open inside another app, which can't install anything. Open the menu and choose <b>Open in {isIphone() ? "Safari" : "Chrome"}</b>, then press Install app again.</p>
      : <ol className="divide-y divide-line"><Step n={1} icon={EllipsisVertical}>Tap the browser's menu.</Step><Step n={2} icon={Download}>Tap <b>Install app</b> or <b>Add to Home screen</b>.</Step></ol>}</Modal> : null;
  return { can: !!w && w !== "installed" && w !== "none", way: w, go, box };
}
export function InstallButton({ className }: { className?: string }) { const i = useInstall(); return i.can ? <><Button kind="secondary" icon={Download} className={cx("w-full", className)} onClick={i.go}>Install app</Button>{i.box}</> : null; }
export function InstallItem({ className, onOpen }: { className: string; onOpen?: () => void }) { const i = useInstall(); return i.can ? <><button type="button" className={className} onClick={() => { onOpen?.(); void i.go(); }}><Download className="size-4" />Install app</button>{i.box}</> : null; }

function useBell() {
  const { me } = useSession(), [s, set] = useState<BellState | null>(null), [busy, setBusy] = useState(false), { toast } = useFeedback(), look = useCallback(() => void bell().then(set), []);
  useEffect(() => { void bellAgain(me.id).then(look); }, [me.id, look]);
  const turn = async (on: boolean) => { setBusy(true); try { await (on ? bellOn(me.id) : bellOff(me.id)); toast(on ? "Notifications are on for this device" : "Notifications are off for this device"); } catch (e) { toast((e as Error).message, true); } setBusy(false); look(); };
  return { state: s, busy, turn };
}
/** The one next thing worth doing on this phone. It goes away when done, or for two weeks after "Not now". */
export function PhoneCard() {
  const i = useInstall(), b = useBell(), [later, setLater] = useState(true); useEffect(() => { try { setLater(Number(localStorage.getItem("phone-later") ?? 0) > Date.now()); } catch { setLater(false); } }, []);
  const first = i.can && i.way !== "none", next = !first && b.state === "off"; if (later || (!first && !next)) return null;
  const hide = () => { try { localStorage.setItem("phone-later", String(Date.now() + 14 * 864e5)); } catch {} setLater(true); };
  return <section aria-label="Set up this phone" className="card mb-5 flex flex-wrap items-center gap-4 p-4 sm:p-5"><Chip icon={first ? MonitorSmartphone : Bell} tint="violet" className="size-12" /><div className="min-w-0 flex-1 basis-52"><p className="font-bold">{first ? "Keep Campus Connect on your phone" : "Get told straight away"}</p><p className="text-sm text-ink-2">{first ? "It opens like any other app, with no link to look for." : "Marks, class changes and announcements come as phone notifications."}</p></div><div className="flex items-center gap-1">{first ? <Button icon={Download} onClick={i.go}>Install app</Button> : <Button icon={Bell} busy={b.busy} onClick={() => b.turn(true)}>Turn on</Button>}<Button kind="ghost" icon={X} aria-label="Not now" onClick={hide} /></div>{i.box}</section>;
}
export function BellSetting() {
  const b = useBell(), i = useInstall(); if (!b.state) return null;
  return <div className="flex flex-wrap items-center gap-3 border-b border-line pb-4"><div className="min-w-0 flex-1 basis-56"><p className="font-semibold">Notifications on this device</p><p className="text-sm text-ink-2">{b.state === "on" ? "On. Messages arrive even when the app is closed." : b.state === "blocked" ? "Blocked. Allow notifications for Campus Connect in your phone's or browser's settings." : b.state === "unsupported" ? (i.way === "iphone" ? "On an iPhone, install the app first. Then turn them on inside it." : "This browser can't show them.") : "Off. Turn them on to hear about marks, class changes and announcements."}</p></div>{b.state === "on" ? <Button small kind="secondary" icon={BellOff} busy={b.busy} onClick={() => b.turn(false)}>Turn off</Button> : b.state === "off" ? <Button small icon={Bell} busy={b.busy} onClick={() => b.turn(true)}>Turn on</Button> : i.way === "iphone" ? <Button small icon={Download} onClick={i.go}>Install app</Button> : null}{i.box}</div>;
}
/** On an iPhone the browser and the installed app keep separate keys, so a phone registered in one doesn't count in the other. */
export function RegisterInApp({ children }: { children: ReactNode }) {
  const i = useInstall(), [anyway, setAnyway] = useState(false); if (i.way !== "iphone" || anyway) return <>{children}</>;
  return <div className="card p-6"><h2 className="text-xl font-bold">Install the app first</h2><p className="mt-1 text-ink-2">On an iPhone, attendance works from the Campus Connect app on your Home Screen. Already installed? Open it there and scan the code inside it.</p><Button className="mt-5 w-full" icon={Download} onClick={i.go}>Install app</Button><Button kind="ghost" className="mt-2 w-full" onClick={() => setAnyway(true)}>Use this browser instead</Button>{i.box}</div>;
}
