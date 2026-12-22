# Going live

Try it on one computer first (see the [README](../README.md)). This page is for the real server.

**The simple way:** [go-live.md](go-live.md) does all of this with one command on a free Oracle server. The steps below are for any other server.

## What you need

- A server with 2 CPU cores, 4 GB of memory and 40 GB of disk, with Docker. The speed test with 3,500 students ran on two cores.
- A web address such as `campus.yourcollege.edu` that points to it.
- Ports 80 and 443 open to the internet.

**The address must be public and use `https://`.** Students on mobile data can't reach a server that lives only inside the campus network, and phones refuse the camera and the protected device key without `https://`.

## 1. Settings

Copy `.env.example` to `.env` on the server and fill in:

| Setting | Value |
|---|---|
| `APP_SECRET` | The output of `openssl rand -base64 48`. Keep a copy somewhere safe: without it, the saved Google and Microsoft connections can't be read |
| `APP_URL` | `https://campus.yourcollege.edu` |
| `DB_PASSWORD` | A new long password, letters and numbers only |
| `DOMAIN` | `campus.yourcollege.edu` |

Never put `.env` in Git, email or chat.

## 2. Start

```
mkdir -p backups && sudo chown 1000 backups
docker compose --profile https up -d --build
docker compose exec api node --import tsx database/seed/create-admin.ts you@college.edu "Your Name"
```

The first command lets the backup tool write to that folder. The last one shows your temporary password once. Open your address, sign in and choose your own.

**Without Docker:** install Node.js 22, PostgreSQL 16 and Python 3.11 or newer, then run `npm ci`, `pip install -r integrations/spreadsheets/requirements.txt`, `npm run setup -- you@college.edu "Your Name"`, `npm run build` and `npm start`. Put a web server with a certificate, such as Caddy or Nginx, in front of port 3000. Keep port 4000 closed to the outside.

## 3. Update later

```
npm run backup          (or: docker compose exec api node --import tsx database/backup.ts)
git pull
docker compose --profile https up -d --build
```

New tables and columns are added at start. Nothing is reset.

## 4. Google: sheets, Drive copies and mail

One Google account does three jobs: it reads the student and marks sheets, keeps copies of attendance, marks and backups in its own Drive, and sends mail. Use the college's own account (for Sai University, adminsaiu29cds@gmail.com).

1. In [Google Cloud Console](https://console.cloud.google.com), signed in as that account, create a project and enable the **Google Sheets API**, **Google Drive API** and **Gmail API**.
2. On the OAuth consent screen, choose *External* and publish the app. An app left in testing is signed out by Google every 7 days.
3. Create an OAuth client of type *Web application* with the redirect address `https://<your address>/api/integrations/google/callback`.
4. Either put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, or paste them in the app under *Imports and integrations, Set up Google* (stored encrypted). Set `GOOGLE_EXPECTED_ACCOUNT` to the account's address so no other account can be connected.
5. Press *Connect* in *Imports and integrations*. Google warns that the app isn't verified: press *Advanced*, then *Go to Campus Connect*. Tick every box.

The app can only read spreadsheets, never change them. In Drive it sees only the files it made itself.

**No access to the sheet?** Download it as Excel and upload the file. It goes through the same preview and checks.

## 5. OneDrive and SharePoint

1. In [Microsoft Entra](https://entra.microsoft.com), register an app with the web redirect address `https://campus.yourcollege.edu/api/integrations/microsoft/callback`.
2. Under *API permissions*, add the delegated Microsoft Graph permissions `User.Read`, `Files.Read.All` and `offline_access`. The college's Microsoft administrator may have to approve them.
3. Create a client secret. Put the ID and secret in `.env`. Set `MICROSOFT_TENANT` to the college's directory ID.
4. Restart, then connect in *Imports and integrations*.

The app never sees a Microsoft password.

## 6. Email

Once Google is connected with mail allowed, mail goes through that account: password links, login details, marks, exams and announcements. Gmail allows about 500 a day, so the app sends at most `EMAILS_PER_DAY` (430) and urgent ones go first; the rest wait for the next day. Another mail server can be used instead by setting `SMTP_URL` and `MAIL_FROM`. Without either, everything still works inside the app, and an Admin gives temporary passwords instead.

## 7. Backups

Run one every night. On Linux, `crontab -e`:

```
30 1 * * *  cd /path/to/campus-connect && docker compose exec -T api node --import tsx database/backup.ts
```

- Copy the `backups` folder to another machine. It holds student records, so store it encrypted.
- Old backups are never deleted for you. Watch the disk.
- **Test a restore every month.** This writes to a new database and compares every table with the backup:
  ```
  docker compose exec api node --import tsx database/restore.ts /data/backups/<folder> campus_connect_check
  ```
- To recover for real, restore into a new database, change the database name in `DATABASE_URL`, copy the backup's `files` folder into the storage folder, and restart.

## 8. Before students use it

- [ ] An Admin has confirmed every policy, the grade scale and the term dates in *Settings*
- [ ] The real student list is imported, and a few records are checked against the original
- [ ] Each coordinator sees only their sections, and each teacher only their groups
- [ ] A phone on **each college Wi-Fi** opens the site and checks in to a trial class
- [ ] A phone on **mobile data** does the same
- [ ] The college's IT team has allowed the address through the firewall and any Wi-Fi login page
- [ ] A backup was made and restored once
- [ ] A reset link arrives by email, if email is set up

## If something goes wrong

| What you see | What to do |
|---|---|
| "The server can't be reached" | `docker compose ps`, then `docker compose logs api --tail 50` |
| Check-in says the device isn't supported | The address isn't `https://`, or the student is in a private window |
| "Python isn't available" on an import | Set `PYTHON_BIN` to your Python and install `requirements.txt` |
| An Admin is locked out | Run the create-admin command from step 2 again with the same email |
| Google or Microsoft asks to reconnect | Open *Imports and integrations* and connect again. Past imports are kept |
| The timetable site changed its format | The last good timetable stays in use, and Admin sees the error |
