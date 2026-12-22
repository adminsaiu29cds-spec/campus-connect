export class ApiError extends Error {
  constructor(message: string, public code: string, public status: number, public details?: unknown) { super(message); }
}
type Body = object | FormData | undefined;

/** Every call to the backend goes through here: one place for errors, sign-out and lost connections. */
export async function api<T = any>(path: string, method = "GET", body?: Body, signal?: AbortSignal): Promise<T> {
  const form = body instanceof FormData;
  let r: Response;
  try {
    r = await fetch(`/api${path}`, { method, signal, credentials: "same-origin", headers: { "x-campus-connect": "1", ...(body && !form ? { "Content-Type": "application/json" } : {}) }, body: form ? body : body ? JSON.stringify(body) : undefined });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(typeof navigator !== "undefined" && !navigator.onLine ? "You're offline. Nothing was saved. Try again once you're connected." : "The server can't be reached. Nothing was saved. Try again in a moment.", "OFFLINE", 0);
  }
  const data = await r.json().catch(() => null);
  if (r.ok) return data as T;
  const err = data?.error;
  const e = new ApiError(err?.message ?? (r.status >= 500 ? "The server can't be reached. Nothing was saved. Try again in a moment." : "That didn't work. Please try again."), err?.code ?? "ERROR", r.status, err?.details);
  if (typeof window !== "undefined" && !location.pathname.startsWith("/login")) {
    if (e.status === 401 && e.code === "SIGNED_OUT") location.assign(`/login?next=${encodeURIComponent(location.pathname)}`);
    if (e.code === "PASSWORD_CHANGE_REQUIRED") location.assign("/login/new-password");
  }
  throw e;
}
export const get = <T = any,>(p: string, s?: AbortSignal) => api<T>(p, "GET", undefined, s);
export const post = <T = any,>(p: string, b?: Body) => api<T>(p, "POST", b ?? {});
export const put = <T = any,>(p: string, b?: Body) => api<T>(p, "PUT", b);
export const patch = <T = any,>(p: string, b?: Body) => api<T>(p, "PATCH", b);
export const del = <T = any,>(p: string) => api<T>(p, "DELETE");
export function toForm(values: Record<string, unknown>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v) && v[0] instanceof File) v.forEach((x) => f.append(k, x)); else if (v instanceof File) f.append(k, v); else f.append(k, String(v));
  }
  return f;
}
export const query = (o: Record<string, unknown>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v)); const s = p.toString(); return s ? `?${s}` : ""; };
/** Downloads through fetch so a failed export shows its reason instead of saving an error page. */
export async function download(path: string) {
  const r = await fetch(`/api${path}`, { headers: { "x-campus-connect": "1" } }).catch(() => { throw new ApiError("The server can't be reached. Try again in a moment.", "OFFLINE", 0); });
  if (!r.ok) { const e = (await r.json().catch(() => null))?.error; throw new ApiError(e?.message ?? "The file couldn't be downloaded.", e?.code ?? "ERROR", r.status); }
  const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "download"), url = URL.createObjectURL(await r.blob()), a = document.createElement("a");
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
