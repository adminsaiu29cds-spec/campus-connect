import { call, IntegrationError, tokenRequest, type Tokens } from "../errors.js";
import type { App } from "../google-sheets/client.js";

/** Delegated and read-only: files the signed-in person can already open. */
export const SCOPES = ["offline_access", "User.Read", "Files.Read.All"];
const host = (tenant: string) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;

export const authUrl = (app: App, tenant: string, state: string, challenge: string) =>
  `${host(tenant)}/authorize?` + new URLSearchParams({ client_id: app.clientId, redirect_uri: app.redirectUri, response_type: "code", response_mode: "query", scope: SCOPES.join(" "), state, code_challenge: challenge, code_challenge_method: "S256" });
export const exchange = (app: App, tenant: string, code: string, verifier: string) =>
  tokenRequest("Microsoft", `${host(tenant)}/token`, { client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: app.redirectUri, grant_type: "authorization_code", code, code_verifier: verifier, scope: SCOPES.join(" ") });
export const refresh = (app: App, tenant: string, t: Tokens) => {
  if (!t.refresh) throw new IntegrationError("RECONNECT", "Microsoft needs you to sign in again.");
  return tokenRequest("Microsoft", `${host(tenant)}/token`, { client_id: app.clientId, client_secret: app.clientSecret, grant_type: "refresh_token", refresh_token: t.refresh, scope: SCOPES.join(" ") });
};
const GRAPH = "https://graph.microsoft.com/v1.0";
export async function accountEmail(access: string) {
  const j = (await (await call("Microsoft", `${GRAPH}/me?$select=mail,userPrincipalName`, { headers: { Authorization: `Bearer ${access}` } })).json()) as { mail?: string; userPrincipalName?: string };
  return j.mail ?? j.userPrincipalName ?? null;
}
/** Opens a OneDrive or SharePoint sharing link. The eTag changes whenever the file does. */
export async function readFile(access: string, link: string) {
  if (!/^https:\/\/([\w-]+\.)*(sharepoint\.com|1drv\.ms|onedrive\.live\.com)\//.test(link)) throw new IntegrationError("BAD_FORMAT", "That doesn't look like a OneDrive or SharePoint link.");
  const share = `u!${Buffer.from(link).toString("base64url")}`, headers = { Authorization: `Bearer ${access}` };
  const item = (await (await call("OneDrive", `${GRAPH}/shares/${share}/driveItem?$select=name,eTag,size,lastModifiedDateTime`, { headers })).json()) as { name: string; eTag: string; size: number; lastModifiedDateTime: string };
  if (item.size > 15 * 1024 * 1024) throw new IntegrationError("BAD_FORMAT", "That file is larger than 15 MB.");
  const data = Buffer.from(await (await call("OneDrive", `${GRAPH}/shares/${share}/driveItem/content`, { headers })).arrayBuffer());
  return { ...item, data };
}
