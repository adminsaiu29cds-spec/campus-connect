"use client";
import { AlertTriangle, BookOpen, CheckCircle2, ClipboardCheck, GraduationCap, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { homeOf, useSession } from "@/contexts/session";
import { useApi } from "@/hooks/useApi";
import { cx, plural } from "@/utils/format";
import { Level, Meter, Ranges, Spark, Trend } from "../charts";
import { Badge, Card, Empty, Load, Note, PageHeader, SectionTag, Stat, Table } from "../ui";

const pc = (v: number | null) => (v === null ? "–" : `${v}%`);

/** Staff: every subject in one table, then one subject in detail. */
export function SubjectDashboard() {
  const q = useApi("/dashboard/subjects"), [pick, setPick] = useState<string | null>(null), { me } = useSession(), home = homeOf(me.roles);
  useEffect(() => { const h = window.location.hash.slice(1); if (h) setPick(h); }, []);
  useEffect(() => { if (!pick && q.data?.items.length === 1) setPick(q.data.items[0].id); }, [q.data, pick]);
  const choose = (id: string) => { setPick(id); history.replaceState(null, "", `#${id}`); setTimeout(() => document.getElementById("subject-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); };
  return <><PageHeader title="Subject dashboard" about="Attendance and marks for each subject, this term. Choose a subject to see its sections, groups, tests and who needs help." />
    <Load q={q} rows={6}>{(d) => d.items.length ? <div className="space-y-5">
      <Card title="All subjects" flush><Table rows={d.items} onRow={(r: any) => choose(r.id)} pageSize={50} columns={[
        { key: "name", label: "Subject", sort: (r: any) => r.name, render: (r: any) => <span className={cx("block min-w-40", pick === r.id && "text-brand-ink")}><b className="block">{r.name}</b><span className="text-sm text-ink-3">{r.code}, {plural(r.groups, "group")}</span></span> },
        { key: "students", label: "Students", sort: (r: any) => r.students, align: "right", render: (r: any) => <span className="tabular-nums">{r.students}</span> },
        { key: "percent", label: "Attendance", sort: (r: any) => r.percent, render: (r: any) => <div className="min-w-36"><Meter percent={r.percent} threshold={r.threshold} /></div> },
        { key: "weeks", label: "Week by week", render: (r: any) => <Spark data={r.weeks} threshold={r.threshold} label={`${r.name} attendance`} /> },
        { key: "below", label: "Below minimum", sort: (r: any) => r.below, render: (r: any) => r.below ? <Badge tone="bad">{plural(r.below, "student")}</Badge> : <span className="text-sm text-ink-3">None</span> },
        { key: "marks", label: "Marks average", sort: (r: any) => r.marks, render: (r: any) => <div className="min-w-36"><Level percent={r.marks} label={`${r.name} marks average`} /></div> },
      ]} /></Card>
      <div id="subject-detail" className="scroll-mt-20">{pick ? <Detail id={pick} home={home} /> : <Note>Choose a subject in the table to see it in detail.</Note>}</div>
    </div> : <Card><Empty title="No subjects to show yet" icon={BookOpen}>Subjects appear here once you have groups this term.</Empty></Card>}</Load></>;
}

function Detail({ id, home }: { id: string; home: string }) {
  const q = useApi(`/dashboard/subjects/${id}`);
  return <Load q={q} rows={6}>{(d) => { const a = d.attendance, m = d.marks; return <div className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-sm text-ink-3">{d.subject.code}</p><h2 className="text-2xl font-extrabold tracking-tight">{d.subject.name}</h2></div><Badge>Minimum {d.threshold}%</Badge></div>
    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"><Stat icon={ClipboardCheck} value={pc(a.percent)} label="Attendance this term" tint="green" /><Stat icon={AlertTriangle} value={a.below} label="Students below the minimum" tint="amber" /><Stat icon={GraduationCap} value={pc(m.average)} label={`Marks average, ${plural(m.count, "mark")}`} /><Stat icon={Users} value={d.students} label="Students" tint="blue" /></div>
    <div className="grid items-start gap-5 xl:grid-cols-2"><Card title="Attendance week by week"><Trend label={`${d.subject.name} attendance by week`} data={a.weeks} threshold={d.threshold} /></Card><Card title="Marks in each test"><Ranges tests={m.tests} /></Card></div>
    <Card title="Sections compared" flush><Table rows={d.sections} id={(r: any) => String(r.section)} columns={[{ key: "section", label: "Section", render: (r: any) => <SectionTag n={r.section} /> }, { key: "students", label: "Students", align: "right", sort: (r: any) => r.students }, { key: "attendance", label: "Attendance", sort: (r: any) => r.attendance, render: (r: any) => <div className="min-w-44"><Meter percent={r.attendance} threshold={d.threshold} /></div> }, { key: "marks", label: "Marks average", sort: (r: any) => r.marks, render: (r: any) => <div className="min-w-40"><Level percent={r.marks} label={`Section ${r.section} marks`} /></div> }]} empty={<Empty title="No classes or marks yet" icon={Users} />} /></Card>
    <Card title="Groups compared" flush><Table rows={d.groups} columns={[{ key: "name", label: "Group", render: (r: any) => <b className="whitespace-nowrap">{r.name.replace(`${d.subject.name}, `, "")}</b> }, { key: "teachers", label: "Teacher", render: (r: any) => r.teachers.join(", ") || "Not assigned" }, { key: "students", label: "Students", align: "right", sort: (r: any) => r.students }, { key: "attendance", label: "Attendance", sort: (r: any) => r.attendance, render: (r: any) => <div className="min-w-44"><Meter percent={r.attendance} threshold={d.threshold} /></div> }, { key: "marks", label: "Marks average", sort: (r: any) => r.marks, render: (r: any) => <div className="min-w-40"><Level percent={r.marks} label={`${r.name} marks`} /></div> }]} /></Card>
    <Card title="Below the minimum" action={a.below > d.belowList.length && <span className="text-sm text-ink-2">Lowest {d.belowList.length} of {a.below}</span>} flush><Table rows={d.belowList} columns={[{ key: "fullName", label: "Student", render: (r: any) => <Link href={`${home}/students/${r.id}`} className="font-semibold hover:underline">{r.fullName}<span className="block text-sm font-normal text-ink-3">{r.prn}</span></Link> }, { key: "section", label: "Section", render: (r: any) => <SectionTag n={r.section} /> }, { key: "percent", label: "Attendance", sort: (r: any) => r.percent, render: (r: any) => <span className="font-bold tabular-nums text-bad">{r.percent}%</span> }, { key: "attended", label: "Attended", render: (r: any) => `${r.attended} of ${r.classes}` }, { key: "need", label: "To reach the minimum", render: (r: any) => r.need === null ? "–" : `Attend the next ${plural(r.need, "class", "classes")}` }]} empty={<Empty title={`Everyone is at ${d.threshold}% or above`} icon={CheckCircle2} />} /></Card>
  </div>; }}</Load>;
}

/** A student's own subjects: attendance, what they can still miss, and each sent mark next to the class average. */
export function MyProgress() {
  const q = useApi("/dashboard/student/subjects");
  return <><PageHeader title="Progress by subject" about="Your attendance and sent marks in each subject this term." />
    <Load q={q} rows={6}>{(d) => { const low = d.items.filter((s: any) => s.attendance.percent !== null && s.attendance.percent < s.threshold); return d.items.length ? <div className="space-y-5">
      {low.length > 0 ? <Note tone="warn">You're below the minimum in {low.map((s: any) => s.name).join(", ")}.</Note> : <Note tone="good">You're at or above the minimum in every subject with classes so far.</Note>}
      <div className="grid items-start gap-5 lg:grid-cols-2">{d.items.map((s: any) => <SubjectCard key={s.id} s={s} />)}</div>
    </div> : <Card><Empty title="No subjects yet" icon={BookOpen}>The college office adds you to your groups.</Empty></Card>; }}</Load></>;
}
function SubjectCard({ s }: { s: any }) {
  const a = s.attendance, low = a.percent !== null && a.percent < s.threshold;
  return <Card><div className="flex items-start justify-between gap-3"><div className="min-w-0 flex-1"><p className="text-sm text-ink-3">{[s.code, ...s.groups.map((g: string) => g.replace(`${s.name}, `, ""))].join(", ")}</p><h2 className="text-lg font-bold">{s.name}</h2>{s.teachers.length > 0 && <p className="text-sm text-ink-2">{s.teachers.join(", ")}</p>}</div><span className="shrink-0 max-[420px]:hidden"><Spark data={a.weeks} threshold={s.threshold} label={`Your ${s.name} attendance`} /></span></div>
    <div className="mt-4"><div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-sm"><b>Attendance</b><span className="text-ink-2">{a.classes ? `${a.attended} of ${a.classes} classes` : "No classes yet"}{a.classPercent !== null && `, class ${a.classPercent}%`}</span></div><Meter percent={a.percent} threshold={s.threshold} />
      {a.classes > 0 && <p className={cx("mt-2 text-sm font-medium", low ? "text-bad" : "text-good")}>{a.need !== undefined ? `Attend the next ${plural(a.need, "class", "classes")} to get back to ${s.threshold}%.` : a.miss ? `You can miss ${plural(a.miss, "more class", "more classes")} and stay at ${s.threshold}%.` : `Don't miss the next class: you're right at ${s.threshold}%.`}</p>}</div>
    <div className="mt-5 border-t border-line pt-4"><b className="text-sm">Marks sent to you</b>{s.marks.length ? <><ul className="mt-2 space-y-3">{s.marks.map((m: any) => <li key={m.name}><div className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-sm"><span className="font-semibold">{m.name}</span><span className="tabular-nums text-ink-2">{m.status === "SCORED" ? `${m.score} / ${m.outOf}` : m.status === "ABSENT" ? "Absent" : "Withheld"}{m.classAverage !== null && `, class average ${m.classAverage}%`}</span></div>{m.status === "SCORED" && <Level percent={m.percent} mark={m.classAverage} label={`${m.name}: your mark`} />}</li>)}</ul>
      {s.marks.some((m: any) => m.classAverage !== null) && <p className="mt-3 flex items-center gap-4 text-xs text-ink-3"><span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-full bg-[var(--chart)]" />Your mark</span><span className="flex items-center gap-1.5"><span className="h-3.5 w-0.5 bg-ink" />Class average</span></p>}</> : <p className="mt-1 text-sm text-ink-3">None yet. Marks show here when your teacher sends them.</p>}</div></Card>;
}
