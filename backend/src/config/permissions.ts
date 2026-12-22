import type { Role } from "../database/client.js";

/** Every permission, with the wording Admin sees on the Permissions screen. */
export const PERMISSIONS = {
  "students.view": "View students in scope",
  "students.manage": "Create and edit students",
  "students.import": "Import students",
  "sections.manage": "Create, rename and deactivate sections",
  "staff.manage": "Manage teachers and coordinators",
  "accounts.manage": "Issue logins and reset passwords",
  "subjects.manage": "Create and edit subjects",
  "groups.manage": "Create groups and assign teachers",
  "enrolments.manage": "Enrol, transfer and withdraw students",
  "enrolments.override": "Override capacity and clash checks",
  "timetable.manage": "Sync and link the timetable",
  "changes.request": "Request class exchanges and substitutions",
  "changes.decide": "Approve class exchanges and substitutions",
  "attendance.view": "View attendance in scope",
  "attendance.run": "Start and close attendance sessions",
  "attendance.manual": "Mark or correct attendance with a reason",
  "attendance.review": "Decide correction requests",
  "devices.manage": "Approve and revoke devices of students in scope",
  "flags.review": "Review suspicious activity",
  "marks.view": "View marks in scope",
  "marks.upload": "Upload marks",
  "marks.approve": "Approve and correct marks in scope",
  "marks.publish": "Send marks to students in scope",
  "assessments.manage": "Set up tests and what they are out of",
  "announcements.send": "Send announcements in scope",
  "assignments.manage": "Create and review assignments",
  "exams.manage": "Manage examinations",
  "leave.review": "Decide leave requests",
  "tickets.manage": "Handle support tickets",
  "documents.manage": "Publish documents",
  "feedback.manage": "Create feedback forms and read responses",
  "mentorship.moderate": "Approve mentors and handle reports",
  "reports.view": "Generate reports in scope",
  "settings.manage": "Change policies and permissions",
  "integrations.manage": "Connect Google, Microsoft and timetable sources",
  "audit.view": "Read the audit log",
} as const;

export type Permission = keyof typeof PERMISSIONS;

export const DEFAULTS: Record<Role, Permission[]> = {
  ADMIN: Object.keys(PERMISSIONS) as Permission[],
  COORDINATOR: [
    "students.view", "attendance.view", "attendance.review", "flags.review", "marks.view",
    "announcements.send", "leave.review", "tickets.manage", "reports.view",
  ],
  TEACHER: [
    "students.view", "changes.request", "attendance.view", "attendance.run", "attendance.manual", "attendance.review", "devices.manage", "flags.review",
    "marks.view", "marks.upload", "marks.approve", "marks.publish", "assessments.manage", "announcements.send", "assignments.manage", "leave.review", "reports.view",
  ],
  STUDENT: [],
};

/** Never grantable to these roles, whatever is ticked on the Permissions screen. */
export const FORBIDDEN: Partial<Record<Role, "all">> = { STUDENT: "all" };
