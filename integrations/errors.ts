export type IntegrationProblem = "RECONNECT" | "NO_ACCESS" | "NOT_FOUND" | "RATE_LIMITED" | "UNAVAILABLE" | "BAD_FORMAT" | "NOT_CONFIGURED";
/** A failure an Admin can act on. The message is shown on the Integrations page as it is. */
export class IntegrationError extends Error {
  constructor(public problem: IntegrationProblem, message: string) { super(message); }
}

/** fetch with a time limit and one retry for the failures that usually clear by themselves. */
export async function call(service: string, url: string, init: RequestInit = {}, tries = 2, wait = 20_000): Promise<Response> {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(wait) });
      if (r.ok) return r;
      if ((r.status >= 500 || r.status === 429) && i < tries) { await new Promise((ok) => setTimeout(ok, 800 * i)); continue; }
      if (r.status === 401) throw new IntegrationError("RECONNECT", `${service} needs you to sign in again.`);
      if ((r.status === 403 || r.status === 404) && !new Headers(init.headers).has("Authorization")) throw new IntegrationError("UNAVAILABLE", `${service} didn't give the expected file (${r.status}). It may be down or may have moved.`);
      if (r.status === 403 && /SERVICE_DISABLED|accessNotConfigured|has not been used in project/.test(await r.clone().text().catch(() => ""))) throw new IntegrationError("NOT_CONFIGURED", `${service} is switched off in your Google Cloud project. Turn on its API there, wait a minute, and try again.`);
      if (r.status === 403) throw new IntegrationError("NO_ACCESS", `The connected ${service} account doesn't have access to this file.`);
      if (r.status === 404) throw new IntegrationError("NOT_FOUND", `${service} can't find this file. It may have been moved, deleted or not shared with the connected account.`);
      if (r.status === 429) throw new IntegrationError("RATE_LIMITED", `${service} is limiting requests. Try again in a few minutes.`);
      throw new IntegrationError("UNAVAILABLE", `${service} answered with an error (${r.status}).`);
    } catch (e) {
      if (e instanceof IntegrationError) throw e;
      if (i < tries) continue;
      throw new IntegrationError("UNAVAILABLE", `${service} couldn't be reached. Check the connection and try again.`);
    }
  }
}

export interface Tokens { access: string; refresh?: string; expiresAt: number }
export async function tokenRequest(service: string, url: string, form: Record<string, string>): Promise<Tokens & { idToken?: string; scope?: string }> {
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form), signal: AbortSignal.timeout(20_000) });
  } catch { throw new IntegrationError("UNAVAILABLE", `${service} couldn't be reached.`); }
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; id_token?: string; scope?: string };
  if (!r.ok || !j.access_token) {
    if (j.error === "invalid_grant") throw new IntegrationError("RECONNECT", `Access to ${service} was removed or has expired. Connect it again.`);
    throw new IntegrationError(r.status >= 500 ? "UNAVAILABLE" : "NOT_CONFIGURED", `${service} refused the sign-in (${j.error ?? r.status}). Check the client ID and secret.`);
  }
  return { access: j.access_token, refresh: j.refresh_token, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000, idToken: j.id_token, scope: j.scope };
}
