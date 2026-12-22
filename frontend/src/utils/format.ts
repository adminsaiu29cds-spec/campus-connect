export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const d = (v: string | Date) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(v));
export const date = (v?: string | Date | null) => (v ? d(v).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "–");
export const shortDate = (v: string | Date) => d(v).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
export const dateTime = (v?: string | Date | null) => (v ? d(v).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "–");
export const time = (t: string) => { const [h, m] = t.split(":").map(Number); return `${h! % 12 || 12}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`; };
export function ago(v?: string | null) {
  if (!v) return "never";
  const s = (Date.now() - new Date(v).getTime()) / 1000;
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} hr ago` : s < 604800 ? `${Math.floor(s / 86400)} days ago` : date(v);
}
/** "IN_PROGRESS" becomes "In progress". */
export const words = (s: string) => { const w = s.toLowerCase().replace(/_/g, " "); return w[0]!.toUpperCase() + w.slice(1); };
export const today = () => new Date().toLocaleDateString("en-CA");
export const addDays = (s: string, n: number) => { const x = new Date(`${s}T00:00:00`); x.setDate(x.getDate() + n); return x.toLocaleDateString("en-CA"); };
export const monday = (s: string) => addDays(s, -((new Date(`${s}T00:00:00`).getDay() + 6) % 7));
export const plural = (n: number, w: string, many = `${w}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? w : many}`;
export const size = (b: number) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
/** "Chrome on Android" from the long text browsers send. */
export function browserName(ua?: string | null) {
  const u = ua ?? "", b = /Edg/.test(u) ? "Edge" : /OPR|Opera/.test(u) ? "Opera" : /SamsungBrowser/.test(u) ? "Samsung Internet" : /Firefox|FxiOS/.test(u) ? "Firefox" : /Chrome|CriOS/.test(u) ? "Chrome" : /Safari/.test(u) ? "Safari" : "A browser";
  const o = /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac OS/.test(u) ? "Mac" : /Linux/.test(u) ? "Linux" : null;
  return o ? `${b} on ${o}` : b;
}
