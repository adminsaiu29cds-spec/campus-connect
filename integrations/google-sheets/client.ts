import { call, IntegrationError, tokenRequest, type Tokens } from "../errors.js";

const G = "https://www.googleapis.com/auth/";
/**
 * One sign-in for three jobs. Sheets are read-only. `drive.file` covers only the files this app creates itself, so it
 * can keep its own copies up to date and can't see anything else in the Drive. `gmail.send` can send and never read.
 */
export const CAN = { sheets: `${G}spreadsheets.readonly`, copies: `${G}drive.file`, mail: `${G}gmail.send` } as const;
export const SCOPES = ["openid", "email", CAN.sheets, CAN.copies, CAN.mail];
export interface App { clientId: string; clientSecret: string; redirectUri: string }

export function authUrl(app: App, state: string, challenge: string, loginHint?: string) {
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: app.clientId, redirect_uri: app.redirectUri, response_type: "code", scope: SCOPES.join(" "), state,
    code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent", ...(loginHint ? { login_hint: loginHint } : {}),
  });
}
const TOKEN = "https://oauth2.googleapis.com/token";
export const exchange = (app: App, code: string, verifier: string) =>
  tokenRequest("Google", TOKEN, { client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: app.redirectUri, grant_type: "authorization_code", code, code_verifier: verifier });
export const refresh = (app: App, t: Tokens) => {
  if (!t.refresh) throw new IntegrationError("RECONNECT", "Google needs you to sign in again.");
  return tokenRequest("Google", TOKEN, { client_id: app.clientId, client_secret: app.clientSecret, grant_type: "refresh_token", refresh_token: t.refresh });
};
export async function accountEmail(access: string) {
  const r = await call("Google", "https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${access}` } });
  return ((await r.json()) as { email?: string }).email ?? null;
}

export function spreadsheetId(link: string) {
  const m = /\/spreadsheets\/d\/([\w-]{20,})/.exec(link) ?? /^([\w-]{30,})$/.exec(link.trim());
  if (!m) throw new IntegrationError("BAD_FORMAT", "That doesn't look like a Google Sheets link.");
  return m[1]!;
}
export async function readSheet(access: string, link: string, tab?: string) {
  const id = spreadsheetId(link), headers = { Authorization: `Bearer ${access}` }, base = `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
  const meta = (await (await call("Google Sheets", `${base}?fields=properties.title,sheets.properties(title,hidden)`, { headers })).json()) as { properties: { title: string }; sheets: { properties: { title: string; hidden?: boolean } }[] };
  const tabs = meta.sheets.filter((s) => !s.properties.hidden).map((s) => s.properties.title);
  const name = tab && tabs.includes(tab) ? tab : tabs[0];
  if (!name) throw new IntegrationError("BAD_FORMAT", "This spreadsheet has no visible sheets.");
  const data = (await (await call("Google Sheets", `${base}/values/${encodeURIComponent(`'${name.replace(/'/g, "''")}'`)}?valueRenderOption=FORMATTED_VALUE`, { headers })).json()) as { values?: string[][] };
  return { title: meta.properties.title, tabs, tab: name, values: data.values ?? [] };
}

/** Sends one plain message from the connected account. */
export async function sendMail(access: string, m: { from: string; to: string; subject: string; text: string }) {
  const clean = (v: string) => v.replace(/[\r\n]+/g, " "), word = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v).toString("base64")}?=`);
  const raw = [`From: ${word("Campus Connect")} <${clean(m.from)}>`, `To: ${clean(m.to)}`, `Subject: ${word(clean(m.subject))}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(m.text).toString("base64").replace(/.{76}/g, "$&\r\n")].join("\r\n");
  await call("Gmail", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw: Buffer.from(raw).toString("base64url") }) }, 1); // never twice: a retry could send it again
}

/** Creates a spreadsheet the app owns, and returns its id. */
export async function createSheet(access: string, title: string) {
  const r = await call("Google Sheets", "https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetId", { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, body: JSON.stringify({ properties: { title } }) });
  return ((await r.json()) as { spreadsheetId: string }).spreadsheetId;
}
type Cell = string | number | null;
/** Replaces the contents of whole tabs, adding any that are missing. Other tabs are left alone. */
export async function writeTabs(access: string, id: string, tabs: { name: string; rows: Cell[][] }[]) {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${id}`, headers = { Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, send = (path: string, body: unknown) => call("Google Sheets", `${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const have = new Set(((await (await call("Google Sheets", `${base}?fields=sheets.properties.title`, { headers })).json()) as { sheets: { properties: { title: string } }[] }).sheets.map((s) => s.properties.title)), fresh = tabs.filter((t) => !have.has(t.name)), at = (n: string) => `'${n.replace(/'/g, "''")}'`;
  if (fresh.length) await send(":batchUpdate", { requests: fresh.map((t) => ({ addSheet: { properties: { title: t.name, gridProperties: { rowCount: Math.max(100, t.rows.length + 20), columnCount: Math.max(12, Math.min(400, (t.rows[0]?.length ?? 1) + 60)), frozenRowCount: 1, frozenColumnCount: 2 } } } })) });
  await send("/values:batchClear", { ranges: tabs.map((t) => at(t.name)) });
  await send("/values:batchUpdate", { valueInputOption: "RAW", data: tabs.map((t) => ({ range: `${at(t.name)}!A1`, values: t.rows.map((r) => r.map((c) => c ?? "")) })) });
}
/** Stores one file in the app's own folder of the Drive. */
export async function uploadFile(access: string, name: string, data: Buffer, parent?: string) {
  const edge = "cc" + Math.random().toString(36).slice(2), body = Buffer.concat([Buffer.from(`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, ...(parent ? { parents: [parent] } : {}) })}\r\n--${edge}\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${edge}--`)]);
  const r = await call("Google Drive", "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": `multipart/related; boundary=${edge}` }, body: new Uint8Array(body) }, 1, 180_000);
  return ((await r.json()) as { id: string }).id;
}
export async function createFolder(access: string, name: string) {
  const r = await call("Google Drive", "https://www.googleapis.com/drive/v3/files?fields=id", { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }) });
  return ((await r.json()) as { id: string }).id;
}
export const deleteFile = (access: string, id: string) => call("Google Drive", `https://www.googleapis.com/drive/v3/files/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${access}` } });

/** A sheet shared with "Anyone with the link" opens without any Google sign-in: Google hands it out as an Excel file. */
let download = (url: string) => fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
/** Tests use a stand-in for Google. */
export const usePublicDownload = (f: typeof download) => { download = f; };
export async function exportXlsx(link: string) {
  const id = spreadsheetId(link);
  let r: Response;
  try { r = await download(`https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`); } catch { throw new IntegrationError("UNAVAILABLE", "Google Sheets didn't answer. Check the internet connection and try again."); }
  if (r.status === 404) throw new IntegrationError("NOT_FOUND", "That sheet doesn't exist. Copy the link again from the address bar.");
  // A private sheet answers with Google's sign-in page instead of a file.
  if (!r.ok || !/spreadsheetml|excel|octet-stream/.test(r.headers.get("content-type") ?? "")) throw new IntegrationError("NO_ACCESS", "This sheet is private.");
  const cd = r.headers.get("content-disposition") ?? "", star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1], plain = /filename="([^"]+)"/i.exec(cd)?.[1];
  let title = "Google Sheet"; try { title = (star ? decodeURIComponent(star) : plain ?? title).replace(/\.xlsx$/i, "") || title; } catch { /* keep the plain name */ }
  return { title, data: Buffer.from(await r.arrayBuffer()) };
}

