/**
 * This browser's identity for attendance: a key pair whose private half can't be exported, kept in IndexedDB.
 * Signing a one-time challenge proves the check-in came from the registered device.
 */
type Pair = { pair: CryptoKeyPair; thumbprint: string; publicKey: { kty: string; crv: string; x: string; y: string } };
const db = () => new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open("campus-connect", 1); r.onupgradeneeded = () => r.result.createObjectStore("keys"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const run = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => { const d = await db(); try { return await new Promise<T>((ok, no) => { const r = fn(d.transaction("keys", mode).objectStore("keys")); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); } finally { d.close(); } };
export const deviceSupported = () => typeof indexedDB !== "undefined" && !!globalThis.crypto?.subtle;
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const loadDevice = (userId: string) => run<Pair | undefined>("readonly", (s) => s.get(userId)).catch(() => undefined);
export async function createDevice(userId: string): Promise<Pair> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]), { kty, crv, x, y } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Required<JsonWebKey>;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ crv, kty, x, y }))), rec = { pair, publicKey: { kty, crv, x, y }, thumbprint: [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, "0")).join("") };
  await run("readwrite", (s) => s.put(rec, userId));
  return rec;
}
export const sign = async (d: Pair, message: string) => b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, d.pair.privateKey, new TextEncoder().encode(message)));
export function deviceName() {
  const u = navigator.userAgent, os = /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android phone" : /Mac/.test(u) ? "Mac" : /Windows/.test(u) ? "Windows PC" : "Computer", b = /Edg\//.test(u) ? "Edge" : /CriOS|Chrome\//.test(u) ? "Chrome" : /Firefox|FxiOS/.test(u) ? "Firefox" : /Safari/.test(u) ? "Safari" : "browser";
  return `${os}, ${b}`;
}
