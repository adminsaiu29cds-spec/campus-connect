# Putting Campus Connect online, free

The result is one address that works for everyone, on any phone or computer, such as **https://saiuconnect.duckdns.org**. It costs ₹0: the server is Oracle's Always Free plan and the address is from DuckDNS.

Use the college account **adminsaiu29cds@gmail.com** for every sign-up below, so the college owns everything.

It takes about an hour, most of it waiting.

## 1. Oracle account (15 minutes)

1. Go to **oracle.com/cloud/free** and press **Start for free**.
2. Sign up with adminsaiu29cds@gmail.com.
3. For **Home region**, choose **India South (Hyderabad)** or **India West (Mumbai)**. It can't be changed later, and free servers only work there.
4. Oracle asks for a credit or debit card to check you are a real person. Prepaid, virtual and PIN-only cards are refused. Nothing is charged while you stay on Always Free.

Oracle closes free accounts that nobody signs in to for a long time, so sign in to cloud.oracle.com about once a month.

## 2. The server (10 minutes)

1. In Oracle, open the menu and go to **Compute**, then **Instances**, then **Create instance**.
2. **Name**: campus-connect.
3. **Image**: press **Change image** and choose **Canonical Ubuntu 24.04**.
4. **Shape**: press **Change shape**, choose **Ampere**, then **VM.Standard.A1.Flex**. Set **2 OCPUs** and **4 GB memory**.
   - Not more memory: Oracle may take back a free server that looks unused, and 4 GB keeps the app looking busy enough.
5. **Networking**: leave **Create new virtual cloud network** and **Assign a public IPv4 address** as they are.
6. **SSH keys**: choose **Generate a key pair for me** and press **Save private key**. A file ending in `.key` goes to your Downloads folder. Keep it safe: it is the only way into the server.
7. Press **Create**. After a minute the server shows **Running** and a **Public IP address**, such as 140.238.10.20. Write it down.

If Oracle says **Out of capacity**, the free servers in your region are all taken right now. Try again a few hours later, or early in the morning.

## 3. Open the web ports (3 minutes)

1. On the server's page, press the **Subnet** link, then **Security**, then **Default Security List**.
2. Press **Add Ingress Rules** and fill in:
   - **Source CIDR**: `0.0.0.0/0`
   - **IP Protocol**: TCP
   - **Destination Port Range**: `80,443`
3. Press **Add Ingress Rules**.

## 4. The address (3 minutes)

1. Go to **duckdns.org** and sign in with Google, using adminsaiu29cds@gmail.com.
2. In **sub domain**, type the name you want, such as `saiuconnect`, and press **add domain**.
3. In the **current ip** box next to it, type the server's public IP from step 2 and press **update ip**.

## 5. Install (30 minutes, mostly waiting)

Open **Terminal** on the Mac and paste these lines one at a time. Put your server's IP where it says `SERVER-IP`.

```
cd ~/Downloads
chmod 600 ssh-key-*.key
scp -i ssh-key-*.key campus-connect.zip ubuntu@SERVER-IP:~
ssh -i ssh-key-*.key ubuntu@SERVER-IP
```

The first time, it asks "Are you sure you want to continue connecting?". Type `yes`.

Now you are on the server. Paste:

```
sudo apt-get install -y unzip && unzip -q campus-connect.zip && cd campus-connect
bash deploy/install.sh saiuconnect.duckdns.org adminsaiu29cds@gmail.com
```

At the end it shows **Super Admin ready** with a temporary password, once. Open the address on your phone, sign in with adminsaiu29cds@gmail.com and that password, and choose your own.

## 6. Connect Google: sheets, Drive copies and mail (15 minutes)

1. Go to **console.cloud.google.com**, signed in as adminsaiu29cds@gmail.com, and create a project called **Campus Connect**.
2. Go to **APIs and services**, then **Library**. Find and **Enable** each of these: **Google Sheets API**, **Google Drive API** and **Gmail API**.
3. Go to **OAuth consent screen** (also called **Google Auth Platform**). Choose **External**, app name **Campus Connect**, and adminsaiu29cds@gmail.com for the emails.
4. Under **Audience**, press **Publish app**. If you skip this, Google disconnects Campus Connect every 7 days.
5. Go to **Clients** (or **Credentials**), press **Create client**, and choose **Web application**.
6. In Campus Connect, open **Imports and integrations** and press **Set up Google**. It shows the redirect address. Copy it into **Authorised redirect URIs** in Google, and press **Create**.
7. Copy the **Client ID** and **Client secret** from Google into Campus Connect and press **Save**, then **Connect**.
8. Google says **Google hasn't verified this app**. That's expected for the college's own app. Press **Advanced**, then **Go to Campus Connect**.
9. Tick **every** box and press **Continue**.
10. Press **Send me a test** next to Email. The mail should arrive within a minute.

## 7. Before students use it

1. **Settings, Admins**: add the second Admin.
2. **Backups and files**: press **Show the recovery code**, write it on paper and keep it in the college office.
3. **Imports and integrations**: import students from the Google Sheet link, and keep it connected.
4. Run one trial class with a few students: QR check-in, then marks.

## Updating to a new version

Copy the new campus-connect.zip to the server the same way as in step 5 (the `scp` line), then on the server:

```
unzip -oq campus-connect.zip && cd campus-connect && bash deploy/install.sh
```

The database, uploaded files, backups and settings stay as they are.

## If something goes wrong

- **The page doesn't open**: check step 3, and that DuckDNS shows the server's IP. On the server, `sudo docker compose ps` shows what is running.
- **See what happened**: on the server, `cd campus-connect && sudo docker compose logs --tail 80`.
- **Locked out of every Admin account**: on the server, `cd campus-connect && sudo docker compose exec api node --import tsx database/seed/create-admin.ts adminsaiu29cds@gmail.com Admin` gives a new temporary password.
