#!/usr/bin/env bash
# Sets up Campus Connect the first time, then starts it. Mac and Linux:  bash start.sh
# Safe to run again. It uses its own database, and never changes or deletes an existing database or .env file.
set -euo pipefail
cd "$(dirname "$0")"
DB_NAME="${DB_NAME:-campus_connect_app}"
say() { printf '\n%s\n' "$1"; }
stop() { printf '\nStopped: %s\n\n' "$1" >&2; exit 1; }

command -v node >/dev/null || stop "Node.js isn't installed. Run: brew install node"
[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -ge 22 ] || stop "Node.js 22 or newer is needed. You have $(node -v)."
command -v python3 >/dev/null || stop "Python 3 isn't installed. Run: brew install python"
for port in 3000 4000; do
  if node -e 'const s=require("net").connect({port:+process.argv[1],host:"localhost"});s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1))' "$port"; then stop "something is already running on port $port. Close that app (press Ctrl + C in its Terminal window), then run this again."; fi
done

if [ ! -f .env ]; then
  command -v psql >/dev/null || stop "PostgreSQL isn't installed. Run: brew install postgresql@16"
  H="${PGHOST:-localhost}"; P="${PGPORT:-5432}"; U="${PGUSER:-$(whoami)}"
  psql -h "$H" -p "$P" -U "$U" -d postgres -Atqc 'SELECT 1' >/dev/null || stop "PostgreSQL isn't answering. Run: brew services start postgresql@16"
  if [ "$(psql -h "$H" -p "$P" -U "$U" -d postgres -Atqc "SELECT count(*) FROM pg_database WHERE datname = '$DB_NAME'")" = 0 ]; then
    say "Creating the database $DB_NAME"; createdb -h "$H" -p "$P" -U "$U" "$DB_NAME"
  fi
  URL="postgresql://$U@$H:$P/$DB_NAME" node -e '
    const fs = require("fs"), secret = require("crypto").randomBytes(48).toString("base64");
    const set = (t, k, v) => t.replace(new RegExp("^" + k + "=.*$", "m"), () => k + "=" + v);
    fs.writeFileSync(".env", set(set(fs.readFileSync(".env.example", "utf8"), "DATABASE_URL", process.env.URL), "APP_SECRET", secret), { mode: 0o600, flag: "wx" });'
  say "Settings saved in .env"
fi

if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then say "Installing. This takes a few minutes the first time."; npm install --no-fund --no-audit; fi
python3 -c 'import pandas, openpyxl, xlrd' 2>/dev/null || { say "Installing the spreadsheet tools"; python3 -m pip install -q -r integrations/spreadsheets/requirements.txt || say "The spreadsheet tools couldn't be installed, so Excel imports won't work yet. Everything else will."; }

say "Preparing the database"
npm run --silent db:generate >/dev/null
npm run --silent db:migrate
npm run --silent db:seed

ADMINS="$(node --env-file=.env -e 'const {Client}=require("pg");(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();console.log((await c.query(`SELECT count(*) n FROM "UserRole" WHERE role = $1`,["ADMIN"])).rows[0].n);await c.end()})()')"
if [ "$ADMINS" = 0 ]; then
  say "Create your Admin login."
  read -r -p "Your email: " EMAIL; read -r -p "Your name: " NAME
  npm run --silent admin -- "$EMAIL" "$NAME"
  read -r -p "Copy the temporary password above, then press Enter to start. "
fi

say "Starting. When it is ready, open http://localhost:3000 and keep this window open. Press Ctrl + C to stop."
exec npm run dev
