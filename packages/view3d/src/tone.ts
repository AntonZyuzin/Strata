export type Rgb = readonly [number, number, number];

/** A token's hex as raw sRGB: what is set is what the screen shows. */
export function rgb(hex: string): Rgb {
  const v = Number.parseInt(hex.replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** From one tone to another: `k` 0…1. */
export function mix(a: Rgb, b: Rgb, k: number): Rgb {
  const at = (i: 0 | 1 | 2) => a[i] + (b[i] - a[i]) * k;
  return [at(0), at(1), at(2)];
}
