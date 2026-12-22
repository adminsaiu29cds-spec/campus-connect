# Campus Connect: guide for the Admin

Everything here is done on the website. You never need the server for daily work.

## Who does what

| Person | Signs in with | Can |
|---|---|---|
| Admin | college email | Everything: students, teachers, sections, subjects, timetable, settings, backups |
| Coordinator | college email | Students of their own section: attendance, marks, leave, corrections |
| Teacher | college email | Their own groups: attendance, marks (enter, send, correct), assignments, announcements |
| Student | PRN | Their timetable, check-in, attendance, marks, assignments, profile |

Keep two Admins (**Settings, Admins**), so the college is never locked out.

## First day

1. **Imports and integrations**: under **Email**, press **Set up Gmail** and follow the steps to make a Gmail *app password* for adminsaiu29cds@gmail.com (a 16-letter code, not the normal password). From then on the app sends mail to everyone, up to about 430 emails a day. Connecting Google is optional: it adds copies in Drive.
2. **Import students**: in Google Sheets press **Share**, set **General access** to **Anyone with the link** (Viewer), then paste the link here. Tick **Keep it connected**, so a change in the sheet reaches the app by itself (checked every 15 minutes).
3. **Teachers**: they come from the timetable. Give each an email and press **Give a login** (or select several and press **Issue logins**).
4. **Subjects and groups**: groups for Sections 1 to 7 are filled from the sheet. For an elective, open the group and press **Add students**, then **Paste a list of PRNs**.
5. **Backups and files**: press **Show the recovery code**, write it on paper and keep it in the office.

## Logins and passwords

- Every student already has an account. On the sign-in page they press **First time here, or forgot your password?**, type their PRN, and get a link in their college mail.
- Nobody can see a password, not even Admin. If someone is stuck, open their page and press **Reset password**. You can email them a link, or show a temporary password to give them yourself. They choose their own when they sign in.
- **Install app**: students press it on the sign-in page or in their menu. On an iPhone it shows the two taps (Share, then Add to Home Screen).

## Attendance

- The teacher presses **Take attendance**, chooses **QR code on the screen**, and students scan it. The code changes every few seconds, so a photo sent to a friend stops working.
- A student who can't scan (no phone, broken camera) is marked by hand by the teacher.
- The phone's location is checked against the campus. A student far away is flagged for the teacher, not refused.
- A new phone has to be approved by the teacher. This stops one student checking in for another.
- **Classes without attendance** shows any class on the timetable that nobody took. The teacher presses **Take attendance** (by hand) or **Didn't happen**.
- Minimum attendance is set per subject by the teacher (75% unless they change it).
- **Delete a day's attendance**: on a finished class, the teacher or Admin presses **Delete** and gives a reason. The students are told.
- Teachers and coordinators get a notification when a student's new phone is waiting for approval.
- A student who falls below the minimum in a subject gets a notification (at most once a week per subject).

## Marks

- Teachers choose their tests from fixed names (Mid 1, Mid 2, Internal, Assignment 1 and 2, Quiz, Practical, End semester) and say what each is out of.
- They type marks or paste a column from Excel, and press **Save**. Students see nothing yet.
- **Send to students**: they tick one test or several, and each student gets one message.
- A sent mark can be corrected with a reason. The old mark and the teacher's name are kept (**History**).
- A teacher can also connect their own Google Sheet. When they change it, the app shows the changes for them to send.
- A teacher can change what a test is **out of** at any time, even after sending, as long as every mark still fits. Students are told.
- A connected marks sheet sends changed marks to students by itself (every 15 minutes), unless the teacher unticks it.
- Admin doesn't need to approve marks. If the college wants that, turn on **Settings, Policies, Marks need Admin's approval**. Admin is then told when marks are waiting, and the teacher is told when they're approved or sent back.

## Subject dashboard

**Subject dashboard** (in the menu) shows each subject: attendance, a week-by-week line, how many students are below the minimum, and the marks average. Choose a subject to compare sections and groups, see how marks spread in each test, and see who is below the minimum and how many classes they must attend. Teachers see only their groups; coordinators only their sections. Students have **Progress by subject**: their attendance, how many classes they can still miss, and each sent mark next to the class average (shown only when 5 or more marks are sent).

## Leave and on duty (OD)

- Students ask for **Personal leave**, **Medical leave** or **On duty (OD)** under **Leave and services**, and can add reports (up to 10 files, also later).
- The section's coordinator decides (Admin if the section has none). When approved, OD counts the student **present** and medical leave **excuses** the classes, also for classes already taken.
- Teachers ask for their own leave or OD the same way; Admin decides in **Requests, Staff leave**.
- A request still waiting can be withdrawn.

## Messages and forms

- **Messages**: Admin, coordinators and teachers can message chosen students: search, a whole group or section, or paste PRNs. Tick **Also send by email** if needed.
- **Forms**: like Google Forms. Add questions (short or long answer, choice, tick boxes, number, date, 1 to 5), choose who answers, and set a closing time. Results show as charts and can be downloaded. People who haven't answered get a reminder a day before it closes.

## Teacher feedback

1. **Teacher feedback, Start feedback**. The usual questions are there; change or add your own. Set a closing time if you like.
2. Every student is asked to rate each of their teachers, once per teacher and group. **Their name is never stored with the answers.**
3. Open the round to see each teacher: the average for every question, how many gave each score, and what students wrote. **Download** gives an Excel file.
4. Tick **Teachers see their own results** (or press **Share with teachers**). They see their own results after it closes, and only if at least 3 students answered.

## Notifications

Everyone gets notifications in the bell, and on their phone if they turned them on. Things that send one: announcements, messages, forms, marks sent or changed, attendance opened for a class, attendance below the minimum, a deleted day's attendance, leave and OD decisions, new phones waiting, tickets, requests to join a group, class changes, exams (new, changed, cancelled, and the day before), work due within a day, handed-in work (for the teacher), and feedback. Important ones also go by email.

## Deleting things

Admin can delete announcements, entries in the import history, support tickets, forms, messages and feedback rounds. Anyone can remove a notification from their own bell. Students' attendance and marks are never deleted this way; they are corrected, with the old value kept.

## Announcements

Choose who it's for (the college, a section, a group or one student). It shows inside the app and goes by email, also to students who haven't signed in yet. Anyone who turned on notifications gets it on their phone too.

## Student profile

Students fill in their own profile; Admin can also edit it (open the student, **Edit profile**), and the student is told. Students add a photo and optional details. Teachers of their groups see the photo, about, phone, links and skills. Parent details, address and date of birth are seen only by Admin and the section's coordinator.

## Files and backups

- **Backups and files** shows the last backup, the copies in Google Drive, and every uploaded file. Deleting a file puts it in the **Recycle bin** for 30 days.
- A backup is made every hour and kept on the server. A locked copy also goes to the college Google Drive.
- Attendance and sent marks are also kept as readable Google Sheets in that Drive, updated every few minutes.

## Next semester

1. **Settings, Terms**: add the new semester and press **Make current**. Old attendance and marks stay, and reports can still show them.
2. **Timetable, Updates, Timetable link**: paste the new link if it changed, press **Test the link**, choose the year, and press **Use this link**.
3. **Subjects and groups**: add the new subjects. Then in **Timetable, Link classes**, press **Create missing groups**.
4. Update the student sheet (new section lists), and press **Check now** on it.
5. Teachers choose the tests for their new groups.

## If something looks wrong

- **The app is down**: whoever runs the server follows "If something goes wrong" in docs/go-live.md. No data is lost while it's down. Classes missed while it was down show in **Classes without attendance**.
- **A student is in the wrong section**: open them and press **Change section**. Their groups, attendance and marks don't change.
- **Who changed something**: **Audit log** shows every change, with the name and time.
