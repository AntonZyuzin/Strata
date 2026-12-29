import { Geometry, Mesh, Shader, UniformGroup } from 'pixi.js';
import { GRID_STEP } from './align';

/**
 * The dots over the background that move with the canvas (07 §7.2, owner
 * 2026-11-15: panning reads against them; the picture's parallax of a few
 * per cent did not show it). One quad over the screen, the dots cut by its
 * fragment shader: no sprite per dot, nothing redrawn while the camera
 * stands.
 *
 * A dot is a square of `DOT_U` pixel units, whole device pixels, centred on
 * a point of the grid the nudge steps on (24 world units, 06 §17), and each
 * device pixel shows as much of it as it covers (☑ B4, 2026-11-27): at a
 * fractional step every dot keeps its weight and its middle exactly, so the
 * gaps do not alternate a pixel narrower and wider, and nothing jumps a pixel
 * as the canvas pans. As the view zooms out the grid's levels — steps of
 * 24 × 2^j world units — fade by how dense they are on the screen, not along
 * an octave: a level `p` CSS px apart shows at `levelStrength(p)`, none at
 * `MIN_PX`, all at `FULL_PX`, smooth at both ends. So each dot's strength is
 * smooth and monotonic in the zoom, the same at every octave, and the
 * densest dots drawn are `MIN_PX` apart.
 */

/** The grid's step in world units: the nudge's and the snapping's (06 §17, §3). */
export const DOT_STEP = GRID_STEP;
/** A level of the grid this dense on the screen, CSS px between its points, is gone. */
export const MIN_PX = 16;
/** A level this sparse on the screen, CSS px between its points, shows in full. */
export const FULL_PX = 64;
/** A dot's side in pixel units (07 §2.3): one unit is lost in the grain. */
export const DOT_U = 2;
/** The levels the shader tells apart: the finest drawn and the next three. */
const LEVELS = 4;
/**
 * The grid's origin is brought to within this many steps of the finest
 * level drawn: the levels' pattern repeats every 2^(LEVELS − 1) of them, and
 * float32 in the shader keeps fractions of a pixel only near zero.
 */
const WRAP = 16;

/** How strongly a level of the grid shows, 0–1, by the CSS px between its points on the screen. */
export function levelStrength(px: number): number {
  const x = Math.min(1, Math.max(0, Math.log2(px / MIN_PX) / Math.log2(FULL_PX / MIN_PX)));
  return x * x * (3 - 2 * x);
}

/** The levels drawn at a zoom: the finest one's step on the screen, CSS px, and the strengths of it and the next three. */
export function dotLevel(zoom: number): { pitch: number; strengths: number[] } {
  // The grid is never finer than the nudge's step; doubling keeps it exact.
  let pitch = DOT_STEP * Math.max(zoom, 1e-3);
  while (pitch < MIN_PX) pitch *= 2;
  const strengths = Array.from({ length: LEVELS }, (_, j) => levelStrength(pitch * 2 ** j));
  return { pitch, strengths };
}

/**
 * How much of a device pixel a dot covers along one axis: `d` — device px
 * from the dot's middle to the pixel's, `side` — the dot's, whole device px.
 * The shader's `cover`, kept here so the tests can sum it.
 */
export function dotCover(d: number, side: number): number {
  return Math.min(1, Math.max(0, side / 2 + 0.5 - Math.abs(d)));
}

/**
 * A point of every level drawn on the screen, CSS px, near the screen:
 * `at` — the world's origin there, `pitch` — the finest level's step. It
 * moves by whole periods of the levels' pattern only, so the dots stay.
 */
export function dotOrigin(at: number, pitch: number): number {
  const period = WRAP * pitch;
  return at - Math.floor(at / period) * period;
}

const vertex = /* glsl */ `
in vec2 aPosition;   // CSS px of the screen

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;

out highp vec2 vScreen;

void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vScreen = aPosition;
}
`;

const fragment = /* glsl */ `
in highp vec2 vScreen;

uniform highp vec2 dotOrigin;   // a point of every level on the screen, CSS px
uniform highp float dotPitch;   // the finest level's step on the screen, CSS px
uniform vec4 dotLevels;         // strengths of the finest level and the next three
uniform highp float dotSide;    // a dot's side, whole device px
uniform float dotOpacity;
uniform vec3 dotInk;
uniform highp float dotRatio;   // device pixels to a CSS px

void main() {
  // Device px from a point of the grid to this pixel's middle.
  highp float pitch = dotPitch * dotRatio;
  highp vec2 q = (vScreen - dotOrigin) * dotRatio;
  // The nearest point of the finest level, and how much of this pixel its
  // dot covers along each axis: the dot's weight and middle stay exact.
  highp vec2 n = floor(q / pitch + 0.5);
  highp vec2 d = abs(q - n * pitch);
  highp vec2 cover = clamp(vec2(dotSide * 0.5 + 0.5) - d, 0.0, 1.0);
  float area = cover.x * cover.y;
  if (area <= 0.0) discard;
  // The point's level: the trailing zeros its two indices share, up to three.
  float strength = dotLevels.x;
  highp vec2 m = mod(n, 2.0);
  if (m.x + m.y < 0.5) strength = dotLevels.y;
  m = mod(n, 4.0);
  if (m.x + m.y < 0.5) strength = dotLevels.z;
  m = mod(n, 8.0);
  if (m.x + m.y < 0.5) strength = dotLevels.w;
  float alpha = dotOpacity * strength * area;
  gl_FragColor = vec4(dotInk * alpha, alpha);
}
`;

export class DotGrid {
  readonly mesh: Mesh<Geometry, Shader>;
  private readonly corners = new Float32Array(8);
  private readonly geometry: Geometry;
  private readonly uniforms: UniformGroup;
  private readonly shader: Shader;
  private opacity = 0;

  /**
   * @param ink the dots' colour, `0xRRGGBB`
   * @param unit the pixel unit, CSS px (07 §2.3)
   * @param ratio device pixels to a CSS px
   */
  constructor(ink: number, unit: number, ratio: number) {
    this.geometry = new Geometry({
      topology: 'triangle-strip',
      attributes: { aPosition: { buffer: this.corners, format: 'float32x2' } },
    });
    this.uniforms = new UniformGroup({
      dotOrigin: { value: new Float32Array(2), type: 'vec2<f32>' },
      dotPitch: { value: DOT_STEP, type: 'f32' },
      dotLevels: { value: new Float32Array(dotLevel(1).strengths), type: 'vec4<f32>' },
      dotSide: { value: dotSide(unit, ratio), type: 'f32' },
      dotOpacity: { value: 0, type: 'f32' },
      dotInk: {
        value: new Float32Array([
          ((ink >> 16) & 255) / 255,
          ((ink >> 8) & 255) / 255,
          (ink & 255) / 255,
        ]),
        type: 'vec3<f32>',
      },
      dotRatio: { value: ratio, type: 'f32' },
    });
    this.shader = Shader.from({
      gl: { vertex, fragment },
      resources: { dotUniforms: this.uniforms },
    });
    this.mesh = new Mesh({ geometry: this.geometry, shader: this.shader });
    this.mesh.visible = false;
  }

  /** How strongly the dots show, 0–1 (07 §7.1 `dots`): their opacity; 0 — none. */
  setStrength(dots: number, max: number): void {
    this.opacity = Math.max(0, Math.min(1, dots)) * max;
    this.uniforms.uniforms.dotOpacity = this.opacity;
    this.mesh.visible = this.opacity > 0;
  }

  /** The pixel unit and the device ratio changed (a screen of another DPR). */
  setScale(unit: number, ratio: number): void {
    this.uniforms.uniforms.dotSide = dotSide(unit, ratio);
    this.uniforms.uniforms.dotRatio = ratio;
  }

  /** Lays the grid out for a screen of w × h and the camera: origin, step, the levels' strengths. */
  follow(cam: { x: number; y: number; zoom: number }, w: number, h: number): void {
    if (!this.mesh.visible) return;
    const c = this.corners;
    if (c[2] !== w || c[5] !== h) {
      c.set([0, 0, w, 0, 0, h, w, h]);
      this.geometry.getBuffer('aPosition').update();
    }
    const { pitch, strengths } = dotLevel(cam.zoom);
    const u = this.uniforms.uniforms;
    const origin = u.dotOrigin as Float32Array;
    origin[0] = dotOrigin(-cam.x * cam.zoom, pitch);
    origin[1] = dotOrigin(-cam.y * cam.zoom, pitch);
    u.dotPitch = pitch;
    (u.dotLevels as Float32Array).set(strengths);
  }

  destroy(): void {
    this.mesh.destroy();
    this.geometry.destroy();
    this.shader.destroy();
  }
}

/** A dot's side in whole device px: `DOT_U` pixel units of `unit` CSS px at `ratio`. */
function dotSide(unit: number, ratio: number): number {
  return Math.max(1, Math.round(DOT_U * unit * ratio));
}
