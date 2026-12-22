#!/usr/bin/env bash
# Puts Campus Connect on the internet from this computer, with a free fixed https:// link from Tailscale Funnel.
#   bash online.sh
# Everyone can open the link while this window stays open and the computer stays awake and online.
# Press Ctrl + C to take it offline again. The database and files stay as they are.
set -euo pipefail
cd "$(dirname "$0")"
say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
stop() { printf '\n\033[31mStopped:\033[0m %s\n\n' "$1" >&2; exit 1; }

[ -f .env ] || stop "Campus Connect isn't set up on this computer yet. Run: bash start.sh"
for port in 3000 4000; do
  if node -e 'const s=require("net").connect({port:+process.argv[1],host:"localhost"});s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1))' "$port"; then
    stop "Campus Connect is already running. Find its Terminal window, press Control + C there, then run this again."
  fi
done

# ── Tailscale: the Mac app, or the command-line version ──
TS=$(command -v tailscale || true)
[ -z "$TS" ] && [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ] && TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
[ -n "$TS" ] || stop "Tailscale isn't installed. Download it from https://tailscale.com/download, open it, sign in, then run this again."
HOST=$("$TS" status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{const j=JSON.parse(s);if(j.BackendState!=="Running"||!j.Self?.DNSName)process.exit(2);console.log(j.Self.DNSName.replace(/\.$/,""))}catch{process.exit(1)}})') \
  || stop "Tailscale isn't signed in. Open the Tailscale app (in the menu bar at the top of the screen), sign in, then run this again."
URL="https://$HOST"

# ── The address goes in the QR codes, emails and sign-in checks ──
URL="$URL" node -e '
  const fs = require("fs"), t = fs.readFileSync(".env", "utf8"), line = "APP_URL=" + process.env.URL;
  fs.writeFileSync(".env", /^APP_URL=.*$/m.test(t) ? t.replace(/^APP_URL=.*$/m, () => line) : t.replace(/\n*$/, "\n") + line + "\n");'
say "The link will be $URL"

say "Getting ready (a few minutes the first time)"
npm install --no-fund --no-audit --silent
npm run --silent db:migrate
npm run --silent db:seed >/dev/null
npm run --silent build >/tmp/campus-connect-build.log 2>&1 || { tail -30 /tmp/campus-connect-build.log; stop "the build failed. Copy the lines above and send them for help."; }

say "Opening the link. The first time, Tailscale shows a web link to allow this: open it and press Enable."
"$TS" funnel --bg 3000 || stop "Tailscale didn't open the link. If it showed a web address above, open it, press Enable, then run this again."
off() { "$TS" funnel reset >/dev/null 2>&1 || true; printf '\nCampus Connect is offline now.\n'; }
trap off EXIT

say "Campus Connect is live at $URL"
echo "Open it on any phone. Keep this window open, the laptop plugged in and the lid open. Press Control + C to stop."
if command -v caffeinate >/dev/null; then caffeinate -dims npm start; else npm start; fi
