# Campus Connect

A college academic management platform for Admins, Section Coordinators, Teachers and Students: subject groups that mix home sections, timetables from the SaiU site, QR attendance, marks and results, announcements, class changes, assignments, exams, student services, mentorship and reports.

## Put it online for the college

Follow [docs/go-live.md](docs/go-live.md): a free Oracle server, a free DuckDNS address, and one command (`bash deploy/install.sh`). The Admin's day-to-day guide is [docs/admin-guide.md](docs/admin-guide.md).

**Just trying it with phones?** On a Mac that already runs it, `bash online.sh` gives a free fixed https:// link through Tailscale Funnel, while the Mac stays on.

## Start it on your computer

**On a Mac or Linux,** with Node.js, PostgreSQL and Python installed, run `bash start.sh` in this folder. It creates its own database, sets everything up the first time, and starts the app. On Windows, or to do it by hand, follow the steps below.

You need [Node.js 22 or newer](https://nodejs.org), [PostgreSQL 16](https://www.postgresql.org/download/) and [Python 3.11 or newer](https://www.python.org/downloads/).

1. Create an empty database, in pgAdmin or with `createdb campus_connect`.
2. Copy `.env.example` to `.env`. Fill in `DATABASE_URL` and `APP_SECRET`. On Windows also set `PYTHON_BIN=python`.
3. Install everything:
   ```
   npm install
   pip install -r integrations/spreadsheets/requirements.txt
   ```
4. Create the tables, the starting sections and subjects, and your Admin login:
   ```
   npm run setup -- you@college.edu "Your Name"
   ```
   It shows a temporary password once.
5. Start it, then open http://localhost:3000:
   ```
   npm run dev
   ```

**Already have a database?** `npm run db:migrate` only adds what is missing. Nothing in this project resets or deletes a database.

## Then, inside the app

The Admin dashboard walks you through it: bring in the timetable, import students, put them in groups, and confirm the college's policies. Attendance minimum, grade scale and QR timing start as **placeholders** until an Admin confirms them in Settings.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app for development |
| `npm run build` then `npm start` | Runs it as in production |
| `npm run db:migrate` | Adds new tables or columns. Safe to repeat |
| `npm run admin -- email "Name"` | Creates an Admin, or resets one who is locked out |
| `npm run backup` | Saves the database and uploaded files into `backups/` |
| `npm run restore -- folder new_name` | Puts a backup into a **new** database and checks it |
| `npm test` | Backend, permission, attendance, import and recovery tests |
| `npm run test:browser` | Real browser tests of every role. Needs Google Chrome |
| `npm run test:load` | Speed with 3,500 students and 840,000 attendance records |
| `npm run typecheck` | Checks the code without running it |

Tests create their own database with a random name, use it, and remove only that one. They never open yours. They need a PostgreSQL user that may create databases; point `TEST_SERVER_URL` at the server to use.

## Folders

| Folder | Contents |
|---|---|
| `frontend/` | The website, in Next.js and React |
| `backend/` | The API and background jobs, in Node.js and Express |
| `database/` | Tables, migrations, starting data, backup and restore |
| `integrations/` | Google Sheets, OneDrive, the timetable site and spreadsheet files |
| `mobile/` | How it works on phones |
| `docs/` | [Architecture](docs/architecture.md), [database](docs/database-design.md), [API](docs/api-documentation.md), [deployment](docs/deployment.md) |
| `tests/` | All tests |
