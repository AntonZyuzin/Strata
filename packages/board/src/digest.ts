/** SHA-256's round constants: the cube roots' fractions of the first 64 primes. */
const K = (() => {
  const k = new Uint32Array(64);
  let n = 0;
  for (let p = 2; n < 64; p++) {
    let prime = true;
    for (let d = 2; d * d <= p; d++) if (p % d === 0) prime = false;
    if (prime) k[n++] = (Math.cbrt(p) % 1) * 2 ** 32;
  }
  return k;
})();

const START = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** SHA-256 (FIPS 180-4) by hand: for a page the browser gives no `crypto.subtle`. */
export function sha256(data: Uint8Array): Uint8Array {
  const h = Uint32Array.from(START);
  const size = ((data.length + 8) >> 6) + 1;
  const msg = new Uint8Array(size * 64);
  msg.set(data);
  msg[data.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(msg.length - 8, Math.floor(data.length / 2 ** 29));
  view.setUint32(msg.length - 4, data.length << 3);
  const w = new Uint32Array(64);
  for (let at = 0; at < msg.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] as number;
      const b = w[i - 2] as number;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16] as number) + s0 + (w[i - 7] as number) + s1;
    }
    let [a, b, c, d, e, f, g, z] = h as unknown as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (z + s1 + ((e & f) ^ (~e & g)) + (K[i] as number) + (w[i] as number)) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      z = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    for (const [i, v] of [a, b, c, d, e, f, g, z].entries()) h[i] = (h[i] as number) + v;
  }
  const out = new Uint8Array(32);
  const o = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) o.setUint32(i * 4, h[i] as number);
  return out;
}

/**
 * A file's id by its content: the same picture twice is one file (10 §11).
 * A server's page over plain HTTP by an address is no secure context
 * (11 §6.0): there is no `crypto.subtle` there, and the same digest is
 * computed by hand.
 */
export async function contentId(file: Blob): Promise<string> {
  const bytes = await file.arrayBuffer();
  const subtle = (globalThis.crypto as Partial<Crypto> | undefined)?.subtle;
  const hash = subtle
    ? new Uint8Array(await subtle.digest('SHA-256', bytes))
    : sha256(new Uint8Array(bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}
