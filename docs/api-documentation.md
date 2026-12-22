# API reference

209 calls, all under `/api`, all JSON unless a file is sent or downloaded. This page is generated from the source: `npx tsx docs/generate-api.ts`.

## Rules for every call

- **Sign in first.** `POST /api/auth/login` with `{ "login": "PRN or email", "password": "…" }` sets an HTTP-only cookie. Everything else needs it, or answers 401.
- **Changes need a header.** Every POST, PUT, PATCH and DELETE must send `x-campus-connect: 1` and come from the app's own address. This stops other websites from acting as a signed-in person.
- **Scope is checked on the server.** A permission says what kind of thing a role may do. On top of that, a coordinator reaches only their sections, a teacher only their groups, and a student only themselves. A record outside someone's scope answers 404, so its existence isn't given away.
- **Errors look the same everywhere:** `{ "error": { "message": "A sentence for people", "code": "A_CODE", "details": … } }`. 400 means something in the request is wrong, 403 not allowed, 404 not found or out of scope, 409 a clash that may need a decision, 428 a new device must solve a puzzle first, 429 slow down.
- **Limits are per account,** never per network address: 600 calls a minute for each person, and less for exports, sign-ins and device changes.
- **Lists** take `q`, `page`, `size`, `sort` and `dir` where they are long, and answer `{ items, total, page, size }`.

## Sign-in, passwords and sessions

| Call | Who may use it |
|---|---|
| `POST /api/auth/login` | Anyone |
| `POST /api/auth/forgot` | Anyone |
| `POST /api/auth/reset` | Anyone |
| `GET /api/auth/me` | Signed in, limited to their own scope |
| `POST /api/auth/logout` | Signed in, limited to their own scope |
| `POST /api/auth/password` | Signed in, limited to their own scope |
| `GET /api/auth/sessions` | Signed in, limited to their own scope |
| `POST /api/auth/sessions/:id/revoke` | Signed in, limited to their own scope |
| `POST /api/auth/preferences` | Signed in, limited to their own scope |

## Logins for students and staff

| Call | Who may use it |
|---|---|
| `POST /api/accounts/issue` | Issue logins and reset passwords |
| `GET /api/accounts/admins` | Issue logins and reset passwords |
| `POST /api/accounts/admins` | Issue logins and reset passwords |
| `POST /api/accounts/admins/:id/remove` | Issue logins and reset passwords |

## Student records and profiles

| Call | Who may use it |
|---|---|
| `GET /api/students` | View students in scope |
| `POST /api/students/lookup` | Enrol, transfer and withdraw students |
| `POST /api/students` | Create and edit students |
| `PATCH /api/students/me` | Students, for themselves |
| `POST /api/students/me/photo` | Students, for themselves |
| `DELETE /api/students/me/photo` | Students, for themselves |
| `GET /api/students/:id` | Signed in, limited to their own scope |
| `PATCH /api/students/:id` | Create and edit students |
| `POST /api/students/:id/status` | Create and edit students |
| `PUT /api/students/:id/results` | Approve and correct marks in scope |

## Home Sections 1 to 7

| Call | Who may use it |
|---|---|
| `GET /api/sections` | Signed in, limited to their own scope |
| `POST /api/sections` | Create, rename and deactivate sections |
| `PATCH /api/sections/:id` | Create, rename and deactivate sections |
| `POST /api/sections/:id/assign` | Create and edit students |

## Teachers

| Call | Who may use it |
|---|---|
| `GET /api/teachers` | Signed in, limited to their own scope |
| `POST /api/teachers` | Manage teachers and coordinators |
| `PATCH /api/teachers/:id` | Manage teachers and coordinators |

## Coordinators and their sections

| Call | Who may use it |
|---|---|
| `GET /api/coordinators` | Manage teachers and coordinators |
| `POST /api/coordinators` | Manage teachers and coordinators |
| `PATCH /api/coordinators/:id` | Manage teachers and coordinators |

## Subjects

| Call | Who may use it |
|---|---|
| `GET /api/subjects` | Signed in, limited to their own scope |
| `POST /api/subjects` | Create and edit subjects |
| `PATCH /api/subjects/:id` | Create and edit subjects |

## Subject groups, their teachers, rosters and class times

| Call | Who may use it |
|---|---|
| `GET /api/groups` | Signed in, limited to their own scope |
| `POST /api/groups` | Create groups and assign teachers |
| `GET /api/groups/:id` | Signed in, limited to their own scope |
| `PATCH /api/groups/:id` | Create groups and assign teachers |
| `PUT /api/groups/:id/teachers` | Create groups and assign teachers |
| `POST /api/groups/:id/cancel` | Create groups and assign teachers |
| `POST /api/groups/:id/slots` | Create groups and assign teachers |
| `DELETE /api/groups/:id/slots/:slotId` | Create groups and assign teachers |

## Who is in which group, moves and requests

| Call | Who may use it |
|---|---|
| `POST /api/enrolments/check` | Enrol, transfer and withdraw students |
| `POST /api/enrolments` | Enrol, transfer and withdraw students |
| `POST /api/enrolments/:id/withdraw` | Enrol, transfer and withdraw students |
| `POST /api/enrolments/:id/move` | Enrol, transfer and withdraw students |
| `GET /api/enrolments/requests` | Signed in, limited to their own scope |
| `GET /api/enrolments/open` | Students, for themselves |
| `POST /api/enrolments/requests` | Students, for themselves |
| `POST /api/enrolments/requests/:id/decide` | Enrol, transfer and withdraw students |
| `POST /api/enrolments/requests/:id/cancel` | Students, for themselves |

## Timetable site sync, links and personal timetables

| Call | Who may use it |
|---|---|
| `GET /api/timetable/mine` | Signed in, limited to their own scope |
| `GET /api/timetable/view` | Signed in, limited to their own scope |
| `GET /api/timetable/versions` | Sync and link the timetable |
| `POST /api/timetable/sync` | Sync and link the timetable |
| `POST /api/timetable/versions/:id/apply` | Sync and link the timetable |
| `POST /api/timetable/versions/:id/reject` | Sync and link the timetable |
| `POST /api/timetable/sources/test` | Sync and link the timetable |
| `PATCH /api/timetable/sources/:id` | Sync and link the timetable |
| `GET /api/timetable/offerings` | Sync and link the timetable |
| `PUT /api/timetable/links/:groupId` | Sync and link the timetable |
| `POST /api/timetable/create-groups` | Create groups and assign teachers |
| `GET /api/timetable/conflicts` | Sync and link the timetable |

## Substitutions, room changes, moves and swaps

| Call | Who may use it |
|---|---|
| `POST /api/class-changes/check` | Request class exchanges and substitutions |
| `POST /api/class-changes` | Request class exchanges and substitutions |
| `GET /api/class-changes` | Signed in, limited to their own scope |
| `POST /api/class-changes/:id/decide` | Approve class exchanges and substitutions |
| `POST /api/class-changes/:id/cancel` | Signed in, limited to their own scope |

## Sessions, QR codes, check-in and corrections

| Call | Who may use it |
|---|---|
| `POST /api/attendance/sessions` | Start and close attendance sessions |
| `GET /api/attendance/sessions` | View attendance in scope |
| `GET /api/attendance/sessions/:id` | View attendance in scope |
| `POST /api/attendance/sessions/:id/qr` | Start and close attendance sessions |
| `POST /api/attendance/sessions/:id/extend` | Start and close attendance sessions |
| `POST /api/attendance/sessions/:id/close` | Start and close attendance sessions |
| `POST /api/attendance/sessions/:id/cancel` | Start and close attendance sessions |
| `POST /api/attendance/sessions/:id/mark` | Mark or correct attendance with a reason |
| `GET /api/attendance/records/:id/history` | View attendance in scope |
| `POST /api/attendance/scan` | Students, for themselves |
| `POST /api/attendance/check-in` | Students, for themselves |
| `GET /api/attendance/mine` | Students, for themselves |
| `POST /api/attendance/corrections` | Students, for themselves |
| `GET /api/attendance/corrections` | Signed in, limited to their own scope |
| `POST /api/attendance/corrections/:id/decide` | Decide correction requests |
| `GET /api/attendance/groups/:id/students` | View attendance in scope |
| `PUT /api/attendance/groups/:id/minimum` | Start and close attendance sessions |
| `GET /api/attendance/missed` | Start and close attendance sessions |
| `POST /api/attendance/not-held` | Start and close attendance sessions |

## Phones registered for attendance

| Call | Who may use it |
|---|---|
| `POST /api/devices/challenge` | Students, for themselves |
| `POST /api/devices` | Students, for themselves |
| `GET /api/devices/mine` | Signed in, limited to their own scope |
| `POST /api/devices/mine/:id/remove` | Students, for themselves |
| `GET /api/devices` | Approve and revoke devices of students in scope |
| `POST /api/devices/:id/decide` | Approve and revoke devices of students in scope |

## Suspicious activity for review

| Call | Who may use it |
|---|---|
| `GET /api/flags` | Review suspicious activity, or Start and close attendance sessions |
| `POST /api/flags/:id/decide` | Review suspicious activity |

## Assessments, mark entry, approval, publishing and the grade scale

| Call | Who may use it |
|---|---|
| `GET /api/marks/mine` | Students, for themselves |
| `GET /api/marks/assessments` | View marks in scope, or Upload marks, or Set up tests and what they are out of |
| `POST /api/marks/assessments` | Set up tests and what they are out of |
| `GET /api/marks/tests` | View marks in scope, or Upload marks |
| `POST /api/marks/groups/:id/tests` | Set up tests and what they are out of |
| `PATCH /api/marks/assessments/:id` | Set up tests and what they are out of |
| `DELETE /api/marks/assessments/:id` | Set up tests and what they are out of |
| `GET /api/marks/groups/:id` | View marks in scope |
| `PUT /api/marks/groups/:id` | Upload marks |
| `GET /api/marks/batches` | View marks in scope |
| `POST /api/marks/approve` | Approve and correct marks in scope |
| `POST /api/marks/return` | Approve and correct marks in scope |
| `POST /api/marks/publish` | Send marks to students in scope |
| `POST /api/marks/:id/correct` | Approve and correct marks in scope |
| `GET /api/marks/:id/history` | View marks in scope |
| `GET /api/marks/grade-scale` | Signed in, limited to their own scope |
| `PUT /api/marks/grade-scale` | Change policies and permissions |

## Student and marks files: upload, map, preview, save

| Call | Who may use it |
|---|---|
| `POST /api/imports/upload` | Signed in, limited to their own scope |
| `POST /api/imports/link` | Signed in, limited to their own scope |
| `POST /api/imports/:id/preview` | Import students, or Upload marks |
| `POST /api/imports/:id/commit` | Import students, or Upload marks |
| `POST /api/imports/:id/undo` | Import students, or Upload marks |
| `POST /api/imports/:id/discard` | Signed in, limited to their own scope |
| `GET /api/imports` | Import students, or Upload marks |

## Exam schedule

| Call | Who may use it |
|---|---|
| `GET /api/exams` | Signed in, limited to their own scope |
| `POST /api/exams` | Manage examinations |
| `PUT /api/exams/:id` | Manage examinations |
| `DELETE /api/exams/:id` | Manage examinations |

## Assignments, submissions and reviews

| Call | Who may use it |
|---|---|
| `GET /api/assignments` | Signed in, limited to their own scope |
| `POST /api/assignments` | Create and review assignments |
| `PATCH /api/assignments/:id` | Create and review assignments |
| `GET /api/assignments/:id/submissions` | Create and review assignments |
| `POST /api/assignments/submissions/:id/review` | Create and review assignments |
| `POST /api/assignments/:id/submit` | Students, for themselves |

## Targeted announcements

| Call | Who may use it |
|---|---|
| `POST /api/announcements/preview` | Send announcements in scope |
| `POST /api/announcements` | Send announcements in scope |
| `GET /api/announcements` | Signed in, limited to their own scope |
| `GET /api/announcements/sent` | Send announcements in scope |
| `POST /api/announcements/:id/withdraw` | Send announcements in scope |
| `POST /api/announcements/:id/acknowledge` | Signed in, limited to their own scope |

## In-app notifications

| Call | Who may use it |
|---|---|
| `GET /api/notifications` | Signed in, limited to their own scope |
| `GET /api/notifications/push` | Signed in, limited to their own scope |
| `POST /api/notifications/push` | Signed in, limited to their own scope |
| `POST /api/notifications/push/off` | Signed in, limited to their own scope |
| `POST /api/notifications/:id/read` | Signed in, limited to their own scope |

## Leave, support tickets, documents, files and feedback

| Call | Who may use it |
|---|---|
| `POST /api/services/leave` | Students, for themselves |
| `GET /api/services/leave` | Signed in, limited to their own scope |
| `POST /api/services/leave/:id/decide` | Decide leave requests |
| `POST /api/services/tickets` | Signed in, limited to their own scope |
| `GET /api/services/tickets` | Signed in, limited to their own scope |
| `POST /api/services/tickets/:id/comment` | Signed in, limited to their own scope |
| `PATCH /api/services/tickets/:id` | Handle support tickets |
| `GET /api/services/documents` | Signed in, limited to their own scope |
| `POST /api/services/documents` | Publish documents |
| `DELETE /api/services/documents/:id` | Publish documents |
| `GET /api/services/files/:id` | Signed in, limited to their own scope |
| `GET /api/services/feedback` | Signed in, limited to their own scope |
| `POST /api/services/feedback` | Create feedback forms and read responses |
| `PATCH /api/services/feedback/:id` | Create feedback forms and read responses |
| `POST /api/services/feedback/:id/answer` | Students, for themselves |
| `GET /api/services/feedback/:id/results` | Create feedback forms and read responses |

## Senior and junior mentorship

| Call | Who may use it |
|---|---|
| `GET /api/mentorship/mentors` | Students, for themselves |
| `GET /api/mentorship/me` | Students, for themselves |
| `PUT /api/mentorship/profile` | Students, for themselves |
| `POST /api/mentorship/resources` | Students, for themselves |
| `POST /api/mentorship/requests` | Students, for themselves |
| `POST /api/mentorship/requests/:id/respond` | Students, for themselves |
| `POST /api/mentorship/requests/:id/messages` | Students, for themselves |
| `POST /api/mentorship/requests/:id/feedback` | Students, for themselves |
| `POST /api/mentorship/requests/:id/report` | Students, for themselves |
| `GET /api/mentorship/admin` | Approve mentors and handle reports |
| `POST /api/mentorship/admin/mentors/:id` | Approve mentors and handle reports |
| `POST /api/mentorship/admin/reports/:id` | Approve mentors and handle reports |

## The rule-based college assistant

| Call | Who may use it |
|---|---|
| `GET /api/chatbot` | Signed in, limited to their own scope |
| `POST /api/chatbot` | Signed in, limited to their own scope |

## Reports, with ?format=csv, xlsx or pdf

| Call | Who may use it |
|---|---|
| `GET /api/reports` | Generate reports in scope |
| `GET /api/reports/:key` | Generate reports in scope |

## One call for each role's dashboard

| Call | Who may use it |
|---|---|
| `GET /api/dashboard/admin` | Signed in, limited to their own scope |
| `GET /api/dashboard/coordinator` | Signed in, limited to their own scope |
| `GET /api/dashboard/teacher` | Signed in, limited to their own scope |
| `GET /api/dashboard/student` | Signed in, limited to their own scope |

## Google, Microsoft and the timetable source

| Call | Who may use it |
|---|---|
| `GET /api/integrations` | Connect Google, Microsoft and timetable sources |
| `PUT /api/integrations/:kind/app` | Connect Google, Microsoft and timetable sources |
| `POST /api/integrations/email/test` | Connect Google, Microsoft and timetable sources |
| `POST /api/integrations/:kind/connect` | Connect Google, Microsoft and timetable sources |
| `GET /api/integrations/:kind/callback` | Connect Google, Microsoft and timetable sources |
| `POST /api/integrations/:kind/disconnect` | Connect Google, Microsoft and timetable sources |

## Policies, permissions, terms and the audit log

| Call | Who may use it |
|---|---|
| `GET /api/system/policies` | Change policies and permissions |
| `PUT /api/system/policies` | Change policies and permissions |
| `GET /api/system/permissions` | Change policies and permissions |
| `PUT /api/system/permissions/:role` | Change policies and permissions |
| `GET /api/system/audit` | Read the audit log |
| `GET /api/system/terms` | Signed in, limited to their own scope |
| `POST /api/system/terms` | Change policies and permissions |
| `PATCH /api/system/terms/:id` | Change policies and permissions |
| `POST /api/system/terms/:id/current` | Change policies and permissions |

## Backups, Drive copies, the recovery code, uploaded files and the recycle bin

| Call | Who may use it |
|---|---|
| `GET /api/safety` | Change policies and permissions |
| `POST /api/safety/backup` | Change policies and permissions |
| `POST /api/safety/copies` | Change policies and permissions |
| `GET /api/safety/backups/:id/file` | Change policies and permissions |
| `POST /api/safety/code` | Change policies and permissions |
| `GET /api/safety/files` | Signed in, limited to their own scope |
| `DELETE /api/safety/files/:id` | Signed in, limited to their own scope |
| `POST /api/safety/files/:id/restore` | Signed in, limited to their own scope |

## Google Sheets kept connected: checked every 15 minutes, changes reviewed and sent

| Call | Who may use it |
|---|---|
| `GET /api/sheets` | Upload marks |
| `POST /api/sheets` | Upload marks |
| `PATCH /api/sheets/:id` | Upload marks |
| `POST /api/sheets/:id/check` | Upload marks |
| `POST /api/sheets/:id/accept` | Upload marks |
| `POST /api/sheets/:id/gone` | Upload marks |
| `POST /api/sheets/:id/ignore` | Upload marks |
| `DELETE /api/sheets/:id` | Upload marks |
