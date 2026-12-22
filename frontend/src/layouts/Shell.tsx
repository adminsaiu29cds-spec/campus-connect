"use client";
import { Bell, BarChart3, BookOpen, CalendarDays, ChevronDown, ClipboardCheck, ClipboardList, CloudOff, FileSpreadsheet, FileText, Folder, GraduationCap, HeartHandshake, Home, Inbox, KeyRound, LayoutGrid, LogOut, Megaphone, Menu, MessageCircleQuestion, Moon, NotebookPen, Plug, QrCode, Repeat, ScrollText, Settings, ShieldCheck, Sun, UserCog, UserRound, Users, X, type LucideIcon, MessageSquare, ListChecks, ChartColumnBig, Star } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Assistant } from "@/components/features/assistant";
import { InstallItem } from "@/components/phone";
import { Avatar, Button, Chip, Empty, Load } from "@/components/ui";
import { bellOff } from "@/utils/phone";
import { HOME, homeOf, SessionProvider, useSession, type RoleName } from "@/contexts/session";
import { useApi } from "@/hooks/useApi";
import { post, del } from "@/services/api";
import { ago, cx, words } from "@/utils/format";

interface Item { href: string; label: string; icon: LucideIcon; needs?: string }
const NAV: Record<RoleName, { title?: string; items: Item[] }[]> = {
  ADMIN: [
    { items: [{ href: "", label: "Dashboard", icon: Home }, { href: "/by-subject", label: "Subject dashboard", icon: ChartColumnBig }] },
    { title: "People", items: [{ href: "/students", label: "Students", icon: Users }, { href: "/teachers", label: "Teachers", icon: UserRound }, { href: "/coordinators", label: "Coordinators", icon: UserCog }, { href: "/sections", label: "Sections", icon: LayoutGrid }] },
    { title: "Academics", items: [{ href: "/subjects", label: "Subjects and groups", icon: BookOpen }, { href: "/timetable", label: "Timetable", icon: CalendarDays }, { href: "/attendance", label: "Attendance", icon: ClipboardCheck }, { href: "/marks", label: "Marks", icon: FileSpreadsheet }, { href: "/assignments", label: "Assignments", icon: NotebookPen }, { href: "/exams", label: "Exams", icon: ScrollText }] },
    { title: "Operations", items: [{ href: "/requests", label: "Requests", icon: Inbox }, { href: "/announcements", label: "Announcements", icon: Megaphone }, { href: "/messages", label: "Messages", icon: MessageSquare }, { href: "/forms", label: "Forms", icon: ListChecks }, { href: "/feedback", label: "Teacher feedback", icon: Star }, { href: "/services", label: "Student services", icon: ClipboardList }, { href: "/mentorship", label: "Mentorship", icon: HeartHandshake }, { href: "/reports", label: "Reports", icon: BarChart3 }] },
    { title: "System", items: [{ href: "/integrations", label: "Imports and integrations", icon: Plug }, { href: "/safety", label: "Backups and files", icon: ShieldCheck }, { href: "/settings", label: "Settings", icon: Settings }, { href: "/audit", label: "Audit log", icon: FileText }] },
  ],
  COORDINATOR: [
    { items: [{ href: "", label: "Dashboard", icon: Home }, { href: "/by-subject", label: "Subject dashboard", icon: ChartColumnBig }, { href: "/students", label: "Students", icon: Users }, { href: "/timetable", label: "Timetable", icon: CalendarDays }, { href: "/attendance", label: "Attendance", icon: ClipboardCheck }, { href: "/marks", label: "Marks", icon: FileSpreadsheet }] },
    { title: "Operations", items: [{ href: "/requests", label: "Requests", icon: Inbox }, { href: "/announcements", label: "Announcements", icon: Megaphone }, { href: "/messages", label: "Messages", icon: MessageSquare }, { href: "/forms", label: "Forms", icon: ListChecks }, { href: "/services", label: "Student services", icon: ClipboardList }, { href: "/reports", label: "Reports", icon: BarChart3, needs: "reports.view" }] },
  ],
  TEACHER: [
    { items: [{ href: "", label: "Dashboard", icon: Home }, { href: "/by-subject", label: "Subject dashboard", icon: ChartColumnBig }, { href: "/groups", label: "My groups", icon: BookOpen }, { href: "/timetable", label: "Timetable", icon: CalendarDays }, { href: "/attendance", label: "Attendance", icon: ClipboardCheck }, { href: "/marks", label: "Marks", icon: FileSpreadsheet }, { href: "/assignments", label: "Assignments", icon: NotebookPen }] },
    { title: "More", items: [{ href: "/changes", label: "Class changes", icon: Repeat }, { href: "/requests", label: "Student requests", icon: Inbox }, { href: "/exams", label: "Exams", icon: ScrollText }, { href: "/announcements", label: "Announcements", icon: Megaphone }, { href: "/messages", label: "Messages", icon: MessageSquare }, { href: "/forms", label: "Forms", icon: ListChecks }, { href: "/feedback", label: "My feedback", icon: Star }, { href: "/services", label: "Leave and support", icon: ClipboardList }, { href: "/files", label: "My uploads", icon: Folder }, { href: "/reports", label: "Reports", icon: BarChart3, needs: "reports.view" }] },
  ],
  STUDENT: [
    { items: [{ href: "", label: "Dashboard", icon: Home }, { href: "/check-in", label: "Check in", icon: QrCode }, { href: "/timetable", label: "Timetable", icon: CalendarDays }, { href: "/subjects", label: "Subjects", icon: BookOpen }, { href: "/progress", label: "Progress by subject", icon: ChartColumnBig }, { href: "/attendance", label: "Attendance", icon: ClipboardCheck }, { href: "/marks", label: "Marks", icon: FileSpreadsheet }, { href: "/assignments", label: "Assignments", icon: NotebookPen }, { href: "/exams", label: "Exams", icon: ScrollText }] },
    { title: "More", items: [{ href: "/announcements", label: "Announcements", icon: Megaphone }, { href: "/messages", label: "Messages", icon: MessageSquare }, { href: "/forms", label: "Forms", icon: ListChecks }, { href: "/feedback", label: "Teacher feedback", icon: Star }, { href: "/services", label: "Leave and services", icon: ClipboardList }, { href: "/mentorship", label: "Mentorship", icon: HeartHandshake }, { href: "/profile", label: "My profile", icon: UserRound }] },
  ],
};
export function Brand() {
  return <span className="flex items-center gap-3"><Chip icon={GraduationCap} /><span className="leading-tight"><span className="block text-lg font-extrabold tracking-tight">Campus Connect</span><span className="block text-xs text-ink-2">Academic management</span></span></span>;
}
export const Waves = ({ className }: { className?: string }) => <svg aria-hidden viewBox="0 0 300 190" preserveAspectRatio="none" className={className}><path d="M0 74C60 34 104 60 150 78s96-62 150-62v174H0Z" fill="var(--wave-1)" /><path d="M0 128c70-46 116 6 176-16 50-18 84-52 124-44v122H0Z" fill="var(--wave-2)" /><path d="M0 176c56-54 128-60 178-40 48 18 88 6 122-6v60H0Z" fill="var(--wave-3)" /></svg>;

function usePopover() {
  const [open, set] = useState(false), ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const off = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) set(false); }; addEventListener("pointerdown", off); addEventListener("keydown", off); return () => { removeEventListener("pointerdown", off); removeEventListener("keydown", off); }; }, [open]);
  return { open, set, ref };
}
function Bells() {
  const { me, reload } = useSession(), p = usePopover(), q = useApi(p.open ? "/notifications" : null), router = useRouter(), role = usePathname().split("/")[1];
  const go = async (n: { id: string; link: string | null }) => { await post(`/notifications/${n.id}/read`).catch(() => {}); reload(); p.set(false); if (n.link) router.push(n.link === "/announcements" ? `/${role}/announcements` : n.link); };
  return <div ref={p.ref} className="relative"><button type="button" aria-label={me.unread ? `Notifications, ${me.unread} unread` : "Notifications"} aria-expanded={p.open} onClick={() => p.set(!p.open)} className="relative grid size-11 place-items-center rounded-xl hover:bg-sunken"><Bell className="size-[22px]" />{me.unread > 0 && <span className="absolute right-1 top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand px-1 text-[11px] font-bold text-on-brand">{me.unread > 99 ? "99+" : me.unread}</span>}</button>
    {p.open && <div className="card fixed inset-x-3 top-16 z-50 max-h-[70dvh] overflow-y-auto float sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-96"><div className="sticky top-0 flex items-center justify-between border-b border-line bg-surface px-4 py-2"><b>Notifications</b><span className="flex gap-1"><Button kind="ghost" small disabled={!me.unread} onClick={async () => { await post("/notifications/all/read"); reload(); q.reload(); }}>Mark all read</Button><Button kind="ghost" small disabled={!q.data?.items.some((n: any) => n.readAt)} onClick={async () => { await del("/notifications/read"); q.reload(); }}>Clear read</Button></span></div>
      <Load q={q}>{(d: any) => d.items.length ? <ul className="divide-y divide-line">{d.items.map((n: any) => <li key={n.id} className="group relative"><button type="button" aria-label={`Remove: ${n.title}`} onClick={async () => { await del(`/notifications/${n.id}`); reload(); q.reload(); }} className="absolute right-2 top-2 grid size-9 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"><X className="size-4" /></button><button type="button" onClick={() => go(n)} className="flex w-full gap-3 py-3 pl-4 pr-12 text-left hover:bg-sunken"><span className={cx("mt-2 size-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-brand")} /><span className="min-w-0"><span className="block font-semibold">{n.title}</span>{n.body && <span className="line-clamp-2 text-sm text-ink-2">{n.body}</span>}<span className="text-xs text-ink-3">{ago(n.createdAt)}</span></span></button></li>)}</ul> : <Empty title="You're all caught up" icon={Bell} />}</Load></div>}</div>;
}
export function ThemeButton() {
  const [dark, set] = useState(false);
  useEffect(() => set(document.documentElement.classList.contains("dark")), []);
  return <button type="button" aria-label={dark ? "Use light mode" : "Use dark mode"} onClick={() => { const d = !dark; document.documentElement.classList.toggle("dark", d); try { localStorage.setItem("theme", d ? "dark" : "light"); } catch {} set(d); }} className="grid size-11 place-items-center rounded-xl hover:bg-sunken">{dark ? <Sun className="size-5" /> : <Moon className="size-5" />}</button>;
}
function Profile({ role }: { role: RoleName }) {
  const { me } = useSession(), p = usePopover(), item = "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left font-medium hover:bg-sunken";
  return <div ref={p.ref} className="relative"><button type="button" aria-expanded={p.open} aria-label="Your account" onClick={() => p.set(!p.open)} className="flex items-center gap-2 rounded-xl p-0.5 sm:pr-2 sm:hover:bg-sunken"><Avatar name={me.name} /><span className="hidden max-w-40 truncate font-semibold sm:block">{me.name}</span><ChevronDown className="hidden size-4 sm:block" /></button>
    {p.open && <div className="card absolute right-0 top-12 z-50 w-64 p-2 float"><div className="px-3 py-2"><p className="truncate font-bold">{me.name}</p><p className="truncate text-sm text-ink-2">{me.student?.prn ?? me.email}</p></div>
      {me.roles.length > 1 && <div className="border-t border-line py-1">{me.roles.map((r) => <Link key={r} href={HOME[r]} onClick={() => p.set(false)} className={cx(item, r === role && "text-brand-ink")}>View as {words(r).toLowerCase()}</Link>)}</div>}
      <div className="border-t border-line pt-1"><Link href={`${HOME[role]}/account`} onClick={() => p.set(false)} className={item}><KeyRound className="size-4" />Account and security</Link><InstallItem className={item} /><button type="button" className={item} onClick={async () => { await bellOff().catch(() => {}); await post("/auth/logout").catch(() => {}); location.assign("/login"); }}><LogOut className="size-4" />Sign out</button></div></div>}</div>;
}
function Frame({ role, children }: { role: RoleName; children: ReactNode }) {
  const { me, can } = useSession(), path = usePathname(), router = useRouter(), [open, setOpen] = useState(false), [off, setOff] = useState(false), [shut, setShut] = useState<string[]>([]);
  const base = HOME[role], here = (h: string) => (h ? path.startsWith(base + h) : path === base);
  useEffect(() => { if (!me.roles.includes(role)) router.replace(homeOf(me.roles)); }, [me.roles, role, router]);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => { const f = () => setOff(!navigator.onLine); f(); addEventListener("online", f); addEventListener("offline", f); return () => { removeEventListener("online", f); removeEventListener("offline", f); }; }, []);
  if (!me.roles.includes(role)) return null;
  const link = (i: Item) => <li key={i.href}><Link href={base + i.href} aria-current={here(i.href) ? "page" : undefined} className={cx("flex min-h-11 items-center gap-3 rounded-xl border border-transparent px-3 font-semibold", here(i.href) ? "key key-brand text-on-brand" : "text-ink-2 hover:bg-sunken hover:text-ink")}><i.icon className="size-5 shrink-0" />{i.label}</Link></li>;
  const tabs: Item[] = role === "STUDENT" ? [{ href: "", label: "Home", icon: Home }, { href: "/timetable", label: "Timetable", icon: CalendarDays }, { href: "/check-in", label: "Check in", icon: QrCode }, { href: "/attendance", label: "Attendance", icon: ClipboardCheck }, { href: "/marks", label: "Marks", icon: FileSpreadsheet }] : [];
  return <div className="lg:grid lg:grid-cols-[272px_minmax(0,1fr)]">
    <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-xl focus:bg-brand focus:px-4 focus:py-2 focus:text-on-brand">Skip to content</a>
    {open && <button type="button" aria-label="Close menu" className="fixed inset-0 z-40 bg-[#120c2a]/50 lg:hidden" onClick={() => setOpen(false)} />}
    <aside className={cx("fixed inset-y-0 left-0 z-50 flex w-[272px] flex-col overflow-hidden border-r border-line bg-[image:var(--face)] bg-surface shadow-[8px_0_30px_-18px_var(--shade)] transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full max-lg:invisible")}>
      <div className="flex items-center justify-between px-4 py-5"><Brand /><button type="button" aria-label="Close menu" className="grid size-11 place-items-center rounded-xl hover:bg-sunken lg:hidden" onClick={() => setOpen(false)}><X className="size-5" /></button></div>
      <nav aria-label="Main" className="relative z-10 flex-1 space-y-3 overflow-y-auto px-3 pb-6">{NAV[role].map((g, i) => { const items = g.items.filter((x) => !x.needs || can(x.needs)), closed = !!g.title && shut.includes(g.title) && !items.some((x) => here(x.href)); return <div key={i}>{g.title && <button type="button" aria-expanded={!closed} onClick={() => setShut((s) => (s.includes(g.title!) ? s.filter((x) => x !== g.title) : [...s, g.title!]))} className="flex min-h-9 w-full items-center justify-between rounded-lg px-3 text-[13px] font-semibold text-ink-3 hover:text-ink">{g.title}<ChevronDown className={cx("size-4 transition-transform", closed && "-rotate-90")} /></button>}{!closed && <ul className="space-y-1">{items.map(link)}</ul>}</div>; })}</nav>
      <Waves className="pointer-events-none h-24 w-full shrink-0" />
    </aside>
    <div className="min-w-0"><header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2 border-b border-line bg-bg/90 px-4 backdrop-blur sm:px-6 lg:px-8"><button type="button" aria-label="Open menu" className="grid size-11 place-items-center rounded-xl hover:bg-sunken lg:hidden" onClick={() => setOpen(true)}><Menu className="size-6" /></button><span className="hidden font-semibold text-ink-2 lg:block">{role === "STUDENT" ? me.student?.homeSection?.name : role === "COORDINATOR" ? me.sections.map((s) => s.name).join(", ") || "No sections assigned yet" : "Sai University"}</span><div className="flex items-center gap-1"><ThemeButton /><Bells /><Profile role={role} /></div></header>
      {off && <div role="status" className="flex items-center justify-center gap-2 bg-warn-soft px-4 py-2 text-sm font-semibold text-warn"><CloudOff className="size-4" />You're offline. What you see may be out of date, and changes can't be saved.</div>}
      <main id="main" className={cx("mx-auto max-w-[1360px] px-4 py-6 sm:px-6 lg:px-8", tabs.length ? "pb-28 lg:pb-10" : "pb-16")}>{children}</main></div>
    {tabs.length > 0 && <nav aria-label="Quick links" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">{tabs.map((t) => <Link key={t.href} href={base + t.href} aria-current={here(t.href) ? "page" : undefined} className={cx("grid min-h-16 place-content-center justify-items-center gap-1 text-xs font-semibold", here(t.href) ? "text-brand-ink" : "text-ink-2")}><t.icon className={cx("size-[22px]", t.href === "/check-in" && "size-6")} />{t.label}</Link>)}</nav>}
    <Assistant lifted={tabs.length > 0} icon={MessageCircleQuestion} />
  </div>;
}
export const Shell = ({ role, children }: { role: RoleName; children: ReactNode }) => <SessionProvider><Frame role={role}>{children}</Frame></SessionProvider>;
