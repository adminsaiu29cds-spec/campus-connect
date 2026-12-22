/** Solves the small sign-in puzzle the server sets when it sees many wrong passwords. About a second of work. */
const K = new Uint32Array(64), H0 = new Uint32Array(8);
{ let n = 2, c = 0; const frac = (x: number) => ((x - Math.floor(x)) * 4294967296) | 0; while (c < 64) { let p = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { p = false; break; } if (p) { if (c < 8) H0[c] = frac(Math.sqrt(n)); K[c++] = frac(Math.cbrt(n)); } n++; } }
/** First 32 bits of SHA-256 for a short message. */
export function sha256Head(msg: Uint8Array) {
  const len = msg.length, blocks = ((len + 8) >> 6) + 1, w = new Uint32Array(64), data = new Uint8Array(blocks * 64), h = Uint32Array.from(H0); data.set(msg); data[len] = 128; new DataView(data.buffer).setUint32(blocks * 64 - 4, len * 8);
  const v = new DataView(data.buffer), rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < 16; i++) w[i] = v.getUint32(b * 64 + i * 4);
    for (let i = 16; i < 64; i++) { const x = w[i - 15]!, y = w[i - 2]!; w[i] = w[i - 16]! + (rot(x, 7) ^ rot(x, 18) ^ (x >>> 3)) + w[i - 7]! + (rot(y, 17) ^ rot(y, 19) ^ (y >>> 10)); }
    let [a, bb, c, d, e, f, g, hh] = h as unknown as number[];
    for (let i = 0; i < 64; i++) { const t1 = (hh! + (rot(e!, 6) ^ rot(e!, 11) ^ rot(e!, 25)) + ((e! & f!) ^ (~e! & g!)) + K[i]! + w[i]!) | 0, t2 = ((rot(a!, 2) ^ rot(a!, 13) ^ rot(a!, 22)) + ((a! & bb!) ^ (a! & c!) ^ (bb! & c!))) | 0; hh = g; g = f; f = e; e = (d! + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0; }
    h[0]! += a!; h[1]! += bb!; h[2]! += c!; h[3]! += d!; h[4]! += e!; h[5]! += f!; h[6]! += g!; h[7]! += hh!;
  }
  return h[0]!;
}
export async function solve({ challenge, bits }: { challenge: string; bits: number }) {
  const enc = new TextEncoder();
  for (let n = 0; ; n++) { if (sha256Head(enc.encode(`${challenge}:${n}`)) >>> (32 - bits) === 0) return { challenge, nonce: String(n) }; if (n % 20_000 === 19_999) await new Promise((r) => setTimeout(r)); }
}
