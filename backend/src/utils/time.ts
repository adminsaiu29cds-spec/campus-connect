/** The college runs on one clock, wherever the server is. */
export const TZ = process.env.INSTITUTION_TZ || "Asia/Kolkata";
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function parts(d: Date) {
  return Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
}
export const localDate = (d = new Date()) => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
export const localTime = (d = new Date()) => { const p = parts(d); return `${p.hour}:${p.minute}`; };
/** A calendar date, stored at UTC midnight (the way Postgres DATE columns round-trip). */
export const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
export const dayStr = (d: Date) => d.toISOString().slice(0, 10);
export const weekday = (s: string) => day(s).getUTCDay();
export const addDays = (s: string, n: number) => dayStr(new Date(day(s).getTime() + n * 864e5));
export const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const overlaps = (a: { startTime: string; endTime: string }, b: { startTime: string; endTime: string }) =>
  mins(a.startTime) < mins(b.endTime) && mins(b.startTime) < mins(a.endTime);
/** The instant a local wall-clock time happens. */
export function instant(date: string, time: string) {
  const guess = new Date(`${date}T${time}:00.000Z`);
  const p = parts(guess);
  const shown = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}
