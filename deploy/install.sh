#!/usr/bin/env bash
# Puts Campus Connect on a new Ubuntu server, or updates it to the code in this folder.
#
#   First time:   bash deploy/install.sh saiuconnect.duckdns.org adminsaiu29cds@gmail.com
#   Update later: bash deploy/install.sh
#
# Safe to run again. It never deletes the database, uploaded files or backups, and keeps the settings in .env.
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
stop() { printf '\n\033[31mStopped:\033[0m %s\n\n' "$1" >&2; exit 1; }
[ "$(uname -s)" = Linux ] || stop "run this on the server, not on your own computer."
command -v sudo >/dev/null || stop "sudo is missing."

# ── Settings ──
if [ -f .env ]; then
  DOMAIN=$(grep -E '^DOMAIN=' .env | cut -d= -f2-); ADMIN=$(grep -E '^ADMIN_EMAIL=' .env | cut -d= -f2-)
  [ -n "$DOMAIN" ] || stop ".env has no DOMAIN. Add a line DOMAIN=yourname.duckdns.org"
else
  DOMAIN=${1:-}; ADMIN=$(printf '%s' "${2:-}" | tr '[:upper:]' '[:lower:]')
  [ -n "$DOMAIN" ] && [ -n "$ADMIN" ] || stop "say the address and the Admin email, like this:
  bash deploy/install.sh saiuconnect.duckdns.org adminsaiu29cds@gmail.com"
  DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN#http://}; DOMAIN=${DOMAIN%%/*}
  [[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || stop "\"$DOMAIN\" doesn't look like an address. Use something like saiuconnect.duckdns.org"
  [[ "$ADMIN" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$ ]] || stop "\"$ADMIN\" doesn't look like an email address."
  umask 077
  cat > .env <<EOF
# Made by deploy/install.sh on $(date -u +%F). Keep this file private: it holds the keys to everything.
APP_URL=https://$DOMAIN
DOMAIN=$DOMAIN
APP_SECRET=$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-60)
DB_PASSWORD=$(openssl rand -hex 24)
ADMIN_EMAIL=$ADMIN
ADMIN_NAME=Admin
# Only this Google account can be connected for sheets, Drive copies and mail.
GOOGLE_EXPECTED_ACCOUNT=$ADMIN
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
MICROSOFT_CLIENT_ID=
MICROSOFT_CLIENT_SECRET=
MICROSOFT_TENANT=organizations
SMTP_URL=
MAIL_FROM=Campus Connect <$ADMIN>
EMAILS_PER_DAY=430
MAX_UPLOAD_MB=15
TRUST_PROXY=2
RUN_JOBS=true
AUTO_BACKUP=true
INSTITUTION_TZ=Asia/Kolkata
EOF
  umask 022
  say "Settings saved in .env"
fi

# ── Docker ──
if ! command -v docker >/dev/null || ! sudo docker compose version >/dev/null 2>&1; then
  say "Installing Docker (a few minutes)"
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 >/dev/null
  sudo systemctl enable --now docker
fi

# ── Memory for building: the website build needs about 3 GB ──
if [ "$(swapon --show --noheadings | wc -l)" = 0 ] && [ "$(awk '/MemTotal/ {print int($2/1048576)}' /proc/meminfo)" -lt 8 ]; then
  say "Adding 4 GB of swap"
  sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap -q /swapfile && sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# ── Open the web ports on the server itself. Oracle's own firewall (the security list) is opened on its website. ──
if command -v iptables >/dev/null; then
  for p in 80 443; do sudo iptables -C INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null || sudo iptables -I INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT; done
  if command -v netfilter-persistent >/dev/null; then sudo netfilter-persistent save >/dev/null 2>&1 || true; fi
fi

# ── The address must already point here, or no certificate can be issued ──
HERE=$(curl -fsS -4 --max-time 10 https://api.ipify.org || true)
THERE=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}' || true)
if [ -n "$HERE" ] && [ "$HERE" != "$THERE" ]; then
  stop "$DOMAIN points to ${THERE:-nowhere}, but this server is $HERE.
  On duckdns.org, put $HERE in the box next to your name and press \"update ip\". Wait a minute, then run this again."
fi

# ── Folders the app writes to (the app runs as user 1000 inside Docker) ──
mkdir -p backups && sudo chown 1000:1000 backups

say "Building and starting Campus Connect (10 to 20 minutes the first time)"
sudo docker compose --profile https up -d --build --remove-orphans

say "Waiting for it to answer"
for i in $(seq 90); do
  if curl -fsS --max-time 5 "https://$DOMAIN/api/health" >/dev/null 2>&1; then OK=1; break; fi; sleep 5
done
[ "${OK:-}" = 1 ] || stop "it started but https://$DOMAIN doesn't answer yet.
  Check that ports 80 and 443 are open in Oracle (Networking > Virtual cloud networks > your network > Security > Default security list > Add ingress rules).
  To see what's happening:  sudo docker compose logs --tail 50"

# ── The first Admin, once ──
if [ ! -f deploy/.admin-made ]; then
  say "Creating the first Admin"
  sudo docker compose exec -T api node --import tsx database/seed/create-admin.ts "$ADMIN" "Admin"
  touch deploy/.admin-made
fi

# ── Restart by itself after the server reboots, and clean up old build files once a week ──
echo "17 3 * * 0 root docker image prune -af --filter until=168h >/dev/null 2>&1" | sudo tee /etc/cron.d/campus-connect >/dev/null

say "Campus Connect is live at https://$DOMAIN"
echo "Backups are made every hour inside the server, in $(pwd)/backups."
