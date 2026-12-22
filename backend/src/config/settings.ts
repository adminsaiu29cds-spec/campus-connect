import { isIP } from "node:net";
import { z } from "zod";
import { db } from "../database/client.js";

const isRange = (v: string) => { const [net, bits, more] = v.split("/"), kind = isIP(net ?? ""); return !!kind && more === undefined && /^\d{1,3}$/.test(bits ?? "") && Number(bits) <= (kind === 4 ? 32 : 128); };

export const parsePoint = (v: string) => { const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(v), p = m && { lat: Number(m[1]), lng: Number(m[2]) }; return p && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? p : null; };

/**
 * Institutional policies. The defaults are placeholders, not Sai University policy:
 * each stays marked "not confirmed" until an Admin saves it.
 */
export const POLICIES = {
  "attendance.threshold": { label: "Minimum attendance (%)", group: "Attendance", help: "Below this, students see a shortage warning and exam eligibility is affected.", schema: z.number().min(0).max(100), value: 75 },
  "attendance.lateCountsAsPresent": { label: "Late counts as present", group: "Attendance", help: "Used when working out the percentage.", schema: z.boolean(), value: true },
  "attendance.lateAfterMinutes": { label: "Mark late after (minutes)", group: "Attendance", help: "0 turns late marking off.", schema: z.number().int().min(0).max(120), value: 0 },
  "attendance.excusedHandling": { label: "Excused classes", group: "Attendance", help: "Whether excused classes are left out of the percentage, or count against it.", schema: z.enum(["exclude", "absent"]), value: "exclude", options: { exclude: "Leave out of the percentage", absent: "Count as absent" } },
  "attendance.leaveExcuses": { label: "Approved leave excuses absences", group: "Attendance", help: "Off means approved leave never changes attendance.", schema: z.boolean(), value: false },
  "attendance.windowMinutes": { label: "Attendance window (minutes)", group: "Attendance", help: "A session closes by itself after this long.", schema: z.number().int().min(1).max(180), value: 10 },
  "attendance.qrRotateSeconds": { label: "QR code changes every (seconds)", group: "Anti-proxy", help: "Shorter is harder to share.", schema: z.number().int().min(15).max(30), value: 20 },
  "attendance.newDeviceNeedsApproval": { label: "A changed device needs staff approval", group: "Anti-proxy", help: "The first device registers with the student's password. Later ones wait for approval.", schema: z.boolean(), value: true },
  "attendance.campusNetworks": { label: "College network ranges (information only)", group: "Anti-proxy", help: "Optional. List every campus range, IPv4 or IPv6, one per line. It only notes how each student connected. Any Wi-Fi or mobile data works for attendance, and nobody is blocked or flagged for it.", schema: z.array(z.string().trim().refine(isRange, "Use a range such as 103.21.0.0/16 or 2401:4900::/32")).max(200), value: [] as string[] },
  "attendance.location": { label: "Compare the phone's location at check-in", group: "Anti-proxy", help: "Warns staff when a phone is far from the college or from the rest of the class. It never marks anyone absent, and the location is deleted when the class closes.", schema: z.boolean(), value: true },
  "attendance.campusPoint": { label: "College location", group: "Anti-proxy", help: "Latitude and longitude, as Google Maps shows them when you press and hold on the college.", schema: z.string().trim().refine((v) => !!parsePoint(v), "Use a latitude and longitude, such as 12.653932, 80.157731"), value: "12.653932, 80.157731" },
  "attendance.campusRadius": { label: "Far from college means more than (metres)", group: "Anti-proxy", help: "Measured from the college location, so a large campus needs a larger number.", schema: z.number().int().min(100).max(20_000), value: 1000 },
  "attendance.classRadius": { label: "Away from the class means more than (metres)", group: "Anti-proxy", help: "Measured from the middle of the other phones in the same class. Location indoors can easily be 50 metres off.", schema: z.number().int().min(50).max(2000), value: 150 },
  "marks.approvalRequired": { label: "Marks need Admin's approval", group: "Marks", help: "Off means teachers send marks to their own groups themselves. On means Admin approves them first.", schema: z.boolean(), value: false },
  "mentorship.seniorFromYear": { label: "Seniors start from year", group: "Students", help: "Decides who can mentor, and who \"Senior students\" reaches in announcements.", schema: z.number().int().min(2).max(6), value: 3 },
  "account.sessionHours": { label: "Sign out after (hours)", group: "Security", help: "Applies to new sign-ins.", schema: z.number().int().min(1).max(720), value: 12 },
} satisfies Record<string, { label: string; group: string; help: string; schema: z.ZodType; value: unknown; options?: Record<string, string> }>;

export type PolicyKey = keyof typeof POLICIES;
type Values = { [K in PolicyKey]: z.infer<(typeof POLICIES)[K]["schema"]> };

let cache: { at: number; values: Values } | null = null;

export async function policies(): Promise<Values> {
  if (cache && Date.now() - cache.at < 10_000) return cache.values;
  const rows = await db.systemSetting.findMany({ where: { key: { in: Object.keys(POLICIES) } } });
  const values = Object.fromEntries(Object.entries(POLICIES).map(([k, p]) => {
    const row = rows.find((r) => r.key === k);
    const ok = row ? p.schema.safeParse(row.value) : null;
    return [k, ok?.success ? ok.data : p.value];
  })) as Values;
  cache = { at: Date.now(), values };
  return values;
}
export const clearPolicyCache = () => { cache = null; };
