# Architecture

```
Browser or phone ──https──▶ Website (Next.js, port 3000) ──/api──▶ API (Express, port 4000) ──▶ PostgreSQL
                                                                     │
                                                                     ├─ Python: reads and writes spreadsheets
                                                                     ├─ Uploaded files (STORAGE_DIR)
                                                                     └─ Timetable site, Google Sheets, OneDrive, email
```

The browser only ever talks to one address. The website passes `/api` on to the API, so the sign-in cookie never crosses sites. The API makes every decision about who may see or do what. Hiding a button is only a courtesy.

## Main ideas

**Home section and subject group are separate.** A student has one home section (1 to 7). What they study comes from their enrolments, and each enrolment points to a subject group that can mix students from any sections. Timetable, attendance, marks and assignments all belong to the group, never to the section.

**History is kept.** Moving to another group ends one enrolment and starts another that points back to it. Attendance and marks stay with the group they were earned in. Students who leave are deactivated, not deleted.

**One place decides scope.** `backend/src/utils/access.ts` turns a signed-in person into database filters. Every list and record goes through them, and a record outside someone's scope answers "not found".

**The database enforces the rules that matter most.** One live enrolment per subject and class type, one open attendance session per group, one mark per assessment and student, one current term. Two people clicking at the same moment can't get around them.

## Attendance

1. The teacher starts a session. The roster is the group's active enrolments at that moment.
2. The QR code changes every 15 to 30 seconds. Only a hash is stored. An old code works for 8 more seconds, so a slow scan isn't punished.
3. The phone sends the code and receives a one-time challenge. It signs that with the key made on that phone, and the server checks the signature, the device, the enrolment and the session.
4. Shared devices, repeated codes and out-of-session scans raise a flag for a person to review. A flag never changes attendance by itself.
5. Manual changes need a reason, and both the old and new values are kept.

## Sign-in

Passwords are stored with argon2id. A session is a random token in an HTTP-only cookie, stored hashed. Five wrong passwords pause that account for 15 minutes on devices it hasn't used before; the owner's own devices keep working. When wrong passwords pile up across the whole college, new devices solve a small puzzle first. Nothing is ever limited or blocked by network address, because a whole campus can share one.

## Timetable

Every 15 minutes the API compares the SaiU timetable with the last good copy. An unchanged file does nothing. A changed one is saved with a list of its changes and waits for an Admin to apply it, unless the Admin has turned on automatic updates. A broken or half-empty file is refused. If the site is down, the last good timetable stays. Approved class changes sit on top of it for single dates.

## Failure handling

- An import is checked and previewed first, then saved in one transaction: all of it or none of it.
- Background jobs claim their turn in the database, so two servers don't do the same job.
- If email isn't set up or fails, the notification still appears in the app, and failed emails are retried.
- When the connection drops, screens say so and reload when it returns. Nothing is reported as saved unless the server confirmed it.

## Limits to know about

- Rate limits and the sign-in puzzle are counted in memory, per API process. With several API processes, the limits are looser by that factor.
- The PDF exports use fonts for Latin letters only. Names in other scripts appear as `?` in PDFs, but correctly in Excel and CSV.
- Measured on a small two-core machine that also ran the database: with 3,500 students, screens took under half a second and the longest report under two seconds. 300 students opening their dashboard in the same instant all had it within six seconds.
