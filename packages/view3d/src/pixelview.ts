import * as THREE from 'three';

/**
 * The pixel pipeline of the 3D view spike (S12 §2): the scene is drawn into
 * a target of screen / k (k — whole physical pixels per scene pixel, a
 * multiple of the pixel unit `u`, 07 §2.3), then onto the screen by the
 * nearest neighbour; one pass outlines silhouettes from the id and depth
 * buffers and fades the far side by ordered dither. Light comes from the
 * top left of the screen, as on a raised bevel (07 §2.5): lit faces take a
 * sparse 45° hatch, shaded ones a dense one, the hatch stuck to the world.
 * The camera is a narrow perspective orbiting a target: any yaw and pitch,
 * a smooth zoom; at rest the picture is crisp, in motion its edges may
 * shimmer. Frames are drawn on demand only (07 §10.2); no React here (15 §4).
 */

export type Rgb = readonly [number, number, number];

/** A token's hex as raw sRGB: what is set is what the screen shows. */
export function rgb(hex: string): Rgb {
  const v = Number.parseInt(hex.replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** Styles of a solid, bits (S12 §3). */
export const STYLE = {
  /** Only a dashed rim on top: an appearance or a ghost. */
  ghost: 1,
  /** A band of the rim colour round the top: the kind's or the node's colour (07 §4.3). */
  band: 2,
  /** A second paper rim inside the band: «Ключевая» (07 §4.5). */
  key: 4,
  /** Dots at the cells' centres on top: a plateau's grid (07 §7.2). */
  dots: 8,
  /** A 45° hatch on top: «Приостановлено» (07 §4.5). */
  paused: 16,
} as const;

/** Hex prisms of one shape: point up for nodes, flat top for plateaus. */
export interface Solids {
  count: number;
  /** x, base y, z. */
  base: Float32Array;
  /** height, circumradius, style bits. */
  dim: Float32Array;
  top: Float32Array;
  rim: Float32Array;
  side: Float32Array;
  /** Pick id: body + 1; 0 — not pickable. */
  pick: Float32Array;
}

export function solids(count: number): Solids {
  return {
    count,
    base: new Float32Array(count * 3),
    dim: new Float32Array(count * 3),
    top: new Float32Array(count * 3),
    rim: new Float32Array(count * 3),
    side: new Float32Array(count * 3),
    pick: new Float32Array(count),
  };
}

/** Line segments: pairs of points; per vertex a colour and a dash (0 solid, 1 every other pixel, 2 one in four). */
export interface Lines {
  pos: Float32Array;
  color: Float32Array;
  dash: Float32Array;
}

export interface PixelPalette {
  bg: Rgb;
  ink: Rgb;
  paper: Rgb;
  pick: Rgb;
  hover: Rgb;
}

/** Pick id of lines: never outlined, never picked. */
const LINE_ID = 16777215;

const SOLID_VS = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
in vec3 normal;
in float face;
in vec3 iBase;
in vec3 iDim;
in vec3 iTop;
in vec3 iRim;
in vec3 iSide;
in float iPick;
out vec3 vNormal;
out vec2 vLocal;
out vec2 vWorld;
out float vFace;
out vec3 vTop;
out vec3 vRim;
out vec3 vSide;
out float vStyle;
out float vPick;
void main() {
  vec3 p = vec3(position.x * iDim.y, position.y * iDim.x, position.z * iDim.y) + iBase;
  vNormal = normal;
  vLocal = position.xz;
  vWorld = p.xz;
  vFace = face;
  vTop = iTop;
  vRim = iRim;
  vSide = iSide;
  vStyle = iDim.z;
  vPick = iPick;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const SOLID_FS = /* glsl */ `
precision highp float;
precision highp int;
in vec3 vNormal;
in vec2 vLocal;
in vec2 vWorld;
in float vFace;
in vec3 vTop;
in vec3 vRim;
in vec3 vSide;
in float vStyle;
in float vPick;
uniform vec3 inkTone;
uniform vec3 paperTone;
uniform vec2 panPx;
uniform vec3 camRight;
uniform float rimPx;
uniform float dotsOn;
layout(location = 0) out highp vec4 outTone;
layout(location = 1) out highp vec4 outPick;

vec4 packId(float id) {
  float r = mod(id, 256.0);
  float g = mod(floor(id / 256.0), 256.0);
  float b = floor(id / 65536.0);
  return vec4(r, g, b, 255.0) / 255.0;
}

/* Distance to the hexagon's edge, circumradius 1: the inradius less the largest projection. */
float edgeDist(vec2 p) {
#ifdef FLAT_TOP
  vec2 a = vec2(0.8660254, 0.5);
  vec2 b = vec2(0.0, 1.0);
  vec2 c = vec2(-0.8660254, 0.5);
#else
  vec2 a = vec2(1.0, 0.0);
  vec2 b = vec2(0.5, 0.8660254);
  vec2 c = vec2(-0.5, 0.8660254);
#endif
  float m = max(abs(dot(p, a)), max(abs(dot(p, b)), abs(dot(p, c))));
  return 0.8660254 - m;
}

void main() {
  int style = int(vStyle + 0.5);
  ivec2 pp = ivec2(floor(gl_FragCoord.xy)) + ivec2(panPx);
  vec3 tone;
  if (vFace < 0.5) {
    float e = edgeDist(vLocal);
    float ePx = e / max(fwidth(e), 1e-6);
    if ((style & 1) != 0) {
      if (ePx > 1.0 || ((pp.x + pp.y) & 2) != 0) discard;
      tone = vRim;
    } else {
      tone = vTop;
      if ((style & 8) != 0 && dotsOn > 0.5) {
        float r = vWorld.y / 0.8660254;
        vec3 cube = vec3(vWorld.x - r * 0.5, r, 0.0);
        cube.z = -cube.x - cube.y;
        vec3 rc = floor(cube + 0.5);
        vec3 df = abs(rc - cube);
        if (df.x > df.y && df.x > df.z) rc.x = -rc.y - rc.z;
        else if (df.y > df.z) rc.y = -rc.x - rc.z;
        vec2 c = vec2(rc.x + rc.y * 0.5, rc.y * 0.8660254);
        vec2 fw = max(fwidth(vWorld), vec2(1e-6));
        vec2 dd = abs(vWorld - c) / fw;
        if (dd.x < 0.75 && dd.y < 0.75) tone = mix(tone, paperTone, 0.22);
      }
      if ((style & 2) != 0 && ePx < rimPx) tone = vRim;
      else if (ePx < 1.0) tone = mix(tone, paperTone, 0.3);
      if ((style & 4) != 0 && ePx >= rimPx + 1.0 && ePx < rimPx + 2.0) tone = paperTone;
      if ((style & 16) != 0 && ((pp.x - pp.y) & 3) == 0) tone = mix(tone, inkTone, 0.5);
    }
  } else {
    if ((style & 1) != 0) discard;
    float s = dot(vNormal, camRight);
    int k = (pp.x + pp.y) & 3;
    bool hatch;
    if (s < -0.3) hatch = k == 0;
    else if (s > 0.3) hatch = (k & 1) == 0;
    else hatch = k == 0 || (k == 2 && (pp.y & 1) == 0);
    tone = hatch ? mix(vSide, inkTone, 0.8) : vSide;
  }
  outTone = vec4(tone, 1.0);
  outPick = packId(vPick);
}
`;

const LINE_VS = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
in vec3 color;
in float dash;
out vec3 vTone;
out float vDash;
void main() {
  vTone = color;
  vDash = dash;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const LINE_FS = /* glsl */ `
precision highp float;
precision highp int;
in vec3 vTone;
in float vDash;
uniform vec2 panPx;
layout(location = 0) out highp vec4 outTone;
layout(location = 1) out highp vec4 outPick;
void main() {
  ivec2 pp = ivec2(floor(gl_FragCoord.xy)) + ivec2(panPx);
  if (vDash > 0.5 && ((pp.x + pp.y) & 1) != 0) discard;
  if (vDash > 1.5 && ((pp.x + pp.y) & 3) != 0) discard;
  outTone = vec4(vTone, 1.0);
  outPick = vec4(1.0);
}
`;

const COMPOSE_VS = /* glsl */ `
precision highp float;
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMPOSE_FS = /* glsl */ `
precision highp float;
precision highp int;
uniform sampler2D sceneTone;
uniform sampler2D scenePick;
uniform sampler2D sceneDepth;
uniform float kPx;
uniform vec2 panPx;
uniform vec2 lowSize;
uniform vec3 inkTone;
uniform vec3 bgTone;
uniform vec3 pickTone;
uniform vec3 hoverTone;
uniform float hoverId;
uniform float pickId;
uniform vec2 fogRange;
uniform vec2 nearFar;
uniform float fogMax;
out highp vec4 outFrag;

float idAt(ivec2 p) {
  vec4 v = texelFetch(scenePick, p, 0) * 255.0;
  return floor(v.r + 0.5) + floor(v.g + 0.5) * 256.0 + floor(v.b + 0.5) * 65536.0;
}

float bayer(ivec2 b) {
  int i = b.x + b.y * 4;
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}

void main() {
  ivec2 top = ivec2(lowSize) - 1;
  ivec2 p = min(ivec2(floor(gl_FragCoord.xy / kPx)), top);
  float id = idAt(p);
  float lineId = 16777215.0;
  vec3 tone = id < 0.5 ? bgTone : texelFetch(sceneTone, p, 0).rgb;
  if (id != lineId) {
    float d = texelFetch(sceneDepth, p, 0).r;
    bool edge = false;
    bool outer = false;
    for (int i = 0; i < 4; i++) {
      ivec2 o = i == 0 ? ivec2(1, 0) : (i == 1 ? ivec2(-1, 0) : (i == 2 ? ivec2(0, 1) : ivec2(0, -1)));
      ivec2 q = clamp(p + o, ivec2(0), top);
      float n = idAt(q);
      if (n == lineId || n == id) continue;
      float dn = texelFetch(sceneDepth, q, 0).r;
      if (id > 0.5 && d < dn) edge = true;
      if (n > 0.5 && n == pickId && dn < d) outer = true;
    }
    if (edge) tone = id == pickId ? pickTone : (id == hoverId ? hoverTone : inkTone);
    else if (outer) tone = pickTone;
    if (id > 0.5 && id != pickId) {
      float z = nearFar.x * nearFar.y / (nearFar.y - d * (nearFar.y - nearFar.x));
      float f = clamp((z - fogRange.x) / max(fogRange.y - fogRange.x, 1e-5), 0.0, 1.0) * fogMax;
      ivec2 b = (p + ivec2(panPx)) & 3;
      if (f > bayer(b)) tone = bgTone;
    }
  }
  outFrag = vec4(tone, 1.0);
}
`;

/** A unit hex prism: circumradius 1, from y 0 to 1; flat normals; `face` 0 top, 1 side. */
function prism(flatTop: boolean): THREE.BufferGeometry {
  const pts: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const a = ((flatTop ? 0 : 30) + k * 60) * (Math.PI / 180);
    pts.push([Math.cos(a), Math.sin(a)]);
  }
  const pos: number[] = [];
  const nrm: number[] = [];
  const face: number[] = [];
  for (let k = 0; k < 6; k++) {
    const [ax, az] = pts[k] as [number, number];
    const [bx, bz] = pts[(k + 1) % 6] as [number, number];
    pos.push(0, 1, 0, bx, 1, bz, ax, 1, az);
    nrm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    face.push(0, 0, 0);
    const nx = (ax + bx) / 2;
    const nz = (az + bz) / 2;
    const l = Math.hypot(nx, nz);
    pos.push(ax, 0, az, bx, 0, bz, bx, 1, bz, ax, 0, az, bx, 1, bz, ax, 1, az);
    for (let i = 0; i < 6; i++) nrm.push(nx / l, 0, nz / l);
    face.push(1, 1, 1, 1, 1, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('face', new THREE.Float32BufferAttribute(face, 1));
  return g;
}

/** The lens: a narrow perspective keeps the pixel look and still gives depth. */
const FOV = 35;
const HALF = Math.tan(((FOV / 2) * Math.PI) / 180);
const DEG = Math.PI / 180;

/** The camera orbits a target: yaw round the vertical, pitch above the ground, distance. */
export interface ViewState {
  yaw: number;
  pitch: number;
  dist: number;
  x: number;
  y: number;
  z: number;
}

export class PixelView {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly compose = new THREE.Scene();
  private readonly flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  private target: THREE.WebGLRenderTarget;
  private readonly composeMat: THREE.RawShaderMaterial;
  private readonly solidMats: THREE.RawShaderMaterial[] = [];
  private readonly lineMat: THREE.RawShaderMaterial;
  private meshes = new Map<string, THREE.Mesh | THREE.LineSegments>();
  /** Physical pixels per scene pixel. */
  private k = 2;
  private lowW = 1;
  private lowH = 1;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private scheduled = 0;
  private dead = false;
  /** Where the camera is, and where it goes (an animation of `ms`). */
  state: ViewState = { yaw: 30 * DEG, pitch: 30 * DEG, dist: 40, x: 0, y: 0, z: 0 };
  private from: ViewState | null = null;
  private to: ViewState | null = null;
  private t0 = 0;
  private ms = 0;
  private bounds = { x: 0, y: 0, z: 0, r: 10 };
  private readonly pickBuf = new Uint8Array(4);
  /** Called after each frame: labels follow the camera. */
  onFrame: (() => void) | null = null;
  /** The last frames' CPU time, ms. */
  readonly frameMs: number[] = [];
  reduceMotion = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    palette: PixelPalette,
    /** Scene pixel in units `u`: 1 or 2. */
    private readonly factor = 2,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(1);
    this.renderer.autoClear = false;
    this.target = this.makeTarget(1, 1);
    const flatTone = (t: Rgb) => new THREE.Vector3(...t);
    for (const flatTop of [false, true]) {
      const m = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: SOLID_VS,
        fragmentShader: SOLID_FS,
        defines: flatTop ? { FLAT_TOP: 1 } : {},
        side: THREE.DoubleSide,
        uniforms: {
          inkTone: { value: flatTone(palette.ink) },
          paperTone: { value: flatTone(palette.paper) },
          panPx: { value: new THREE.Vector2() },
          camRight: { value: new THREE.Vector3(1, 0, 0) },
          rimPx: { value: 2 },
          dotsOn: { value: 1 },
        },
      });
      this.solidMats.push(m);
    }
    this.lineMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: LINE_VS,
      fragmentShader: LINE_FS,
      depthWrite: false,
      uniforms: { panPx: { value: new THREE.Vector2() } },
    });
    this.composeMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: COMPOSE_VS,
      fragmentShader: COMPOSE_FS,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        sceneTone: { value: null },
        scenePick: { value: null },
        sceneDepth: { value: null },
        kPx: { value: 2 },
        panPx: { value: new THREE.Vector2() },
        lowSize: { value: new THREE.Vector2(1, 1) },
        inkTone: { value: flatTone(palette.ink) },
        bgTone: { value: flatTone(palette.bg) },
        pickTone: { value: flatTone(palette.pick) },
        hoverTone: { value: flatTone(palette.hover) },
        hoverId: { value: 0 },
        pickId: { value: 0 },
        fogRange: { value: new THREE.Vector2(0.5, 1) },
        nearFar: { value: new THREE.Vector2(0.1, 100) },
        fogMax: { value: 0.45 },
      },
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    );
    const quad = new THREE.Mesh(tri, this.composeMat);
    quad.frustumCulled = false;
    this.compose.add(quad);
  }

  private makeTarget(w: number, h: number): THREE.WebGLRenderTarget {
    const t = new THREE.WebGLRenderTarget(w, h, {
      count: 2,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      generateMipmaps: false,
    });
    const depth = new THREE.DepthTexture(w, h);
    depth.minFilter = THREE.NearestFilter;
    depth.magFilter = THREE.NearestFilter;
    t.depthTexture = depth;
    return t;
  }

  /** The canvas's CSS size and the DPR: the scene pixel is `factor · u` physical pixels. */
  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr;
    const u = Math.max(1, Math.round(dpr));
    this.k = this.factor * u;
    const W = Math.max(1, Math.round(this.cssW * dpr));
    const H = Math.max(1, Math.round(this.cssH * dpr));
    this.renderer.setSize(W, H, false);
    this.canvas.style.width = `${W / dpr}px`;
    this.canvas.style.height = `${H / dpr}px`;
    this.lowW = Math.ceil(W / this.k);
    this.lowH = Math.ceil(H / this.k);
    this.target.setSize(this.lowW, this.lowH);
    this.invalidate();
  }

  /** Physical pixels per scene pixel. */
  get pixel(): number {
    return this.k;
  }

  setSolids(name: string, flatTop: boolean, s: Solids): void {
    this.drop(name);
    if (!s.count) return;
    const g = new THREE.InstancedBufferGeometry();
    const base = prism(flatTop);
    for (const a of ['position', 'normal', 'face']) g.setAttribute(a, base.getAttribute(a));
    g.setAttribute('iBase', new THREE.InstancedBufferAttribute(s.base, 3));
    g.setAttribute('iDim', new THREE.InstancedBufferAttribute(s.dim, 3));
    g.setAttribute('iTop', new THREE.InstancedBufferAttribute(s.top, 3));
    g.setAttribute('iRim', new THREE.InstancedBufferAttribute(s.rim, 3));
    g.setAttribute('iSide', new THREE.InstancedBufferAttribute(s.side, 3));
    g.setAttribute('iPick', new THREE.InstancedBufferAttribute(s.pick, 1));
    g.instanceCount = s.count;
    const mesh = new THREE.Mesh(g, this.solidMats[flatTop ? 1 : 0]);
    mesh.frustumCulled = false;
    this.meshes.set(name, mesh);
    this.scene.add(mesh);
    this.invalidate();
  }

  setLines(name: string, l: Lines): void {
    this.drop(name);
    if (!l.pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(l.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(l.color, 3));
    g.setAttribute('dash', new THREE.BufferAttribute(l.dash, 1));
    const seg = new THREE.LineSegments(g, this.lineMat);
    seg.frustumCulled = false;
    this.meshes.set(name, seg);
    this.scene.add(seg);
    this.invalidate();
  }

  private drop(name: string): void {
    const m = this.meshes.get(name);
    if (!m) return;
    this.scene.remove(m);
    m.geometry.dispose();
    this.meshes.delete(name);
  }

  /** What the scene spans: the camera's depth range and the fog follow it. */
  setBounds(x: number, y: number, z: number, r: number): void {
    this.bounds = { x, y, z, r };
    this.invalidate();
  }

  setHighlight(hoverId: number, pickId: number): void {
    const u = this.composeMat.uniforms;
    if (
      (u.hoverId as THREE.IUniform).value === hoverId &&
      (u.pickId as THREE.IUniform).value === pickId
    )
      return;
    (u.hoverId as THREE.IUniform).value = hoverId;
    (u.pickId as THREE.IUniform).value = pickId;
    this.invalidate();
  }

  /** The distance at which a sphere of radius `r` fills the view. */
  fitDist(r: number): number {
    const aspect = Math.min(1, this.lowW / Math.max(1, this.lowH));
    return (Math.max(r, 1) / (HALF * aspect)) * 1.05;
  }

  /** Where the camera ends up: the animation's end, or now. */
  private get aim(): ViewState {
    return { ...this.state, ...(this.to ?? {}) };
  }

  /** Go to a view; animated unless reduced motion asks otherwise (07 §11.5). */
  go(next: Partial<ViewState>, ms = 260): void {
    const to = { ...this.aim, ...next };
    to.pitch = Math.max(8 * DEG, Math.min(85 * DEG, to.pitch));
    to.dist = Math.max(1.5, Math.min(this.bounds.r * 8 + 20, to.dist));
    if (this.reduceMotion || ms <= 0) {
      this.state = to;
      this.to = null;
      this.from = null;
    } else {
      this.from = { ...this.state };
      this.to = to;
      this.t0 = performance.now();
      this.ms = ms;
      // The short way round.
      const turn = Math.PI * 2;
      this.from.yaw = to.yaw + ((((this.from.yaw - to.yaw) % turn) + turn * 1.5) % turn) - turn / 2;
    }
    this.invalidate();
  }

  /** Camera basis: right and up on the screen, and back towards the camera. */
  private basis(yaw: number, pitch: number) {
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const back = new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      Math.cos(yaw) * Math.cos(pitch),
    );
    const up = new THREE.Vector3().crossVectors(back, right).normalize();
    return { right, up, back };
  }

  /** World units per CSS pixel at the target. */
  private perCss(dist: number): number {
    return (2 * dist * HALF) / Math.max(1, this.cssH);
  }

  /** Drags the world by CSS pixels, at the target's height. */
  panBy(dxCss: number, dyCss: number): void {
    const s = this.aim;
    const k = this.perCss(s.dist);
    const { right, back } = this.basis(s.yaw, s.pitch);
    const away = new THREE.Vector3(-back.x, 0, -back.z).normalize();
    const along = (dyCss * k) / Math.max(0.35, Math.sin(s.pitch));
    this.go(
      {
        x: s.x - right.x * dxCss * k + away.x * along,
        z: s.z - right.z * dxCss * k + away.z * along,
      },
      0,
    );
  }

  /** Turns the camera round the target by CSS pixels: across — yaw, along — pitch. */
  orbitBy(dxCss: number, dyCss: number): void {
    const s = this.aim;
    this.go({ yaw: s.yaw - dxCss * 0.3 * DEG, pitch: s.pitch + dyCss * 0.25 * DEG }, 0);
  }

  /** The world point on the plane y = `level` under CSS x, y. */
  groundAt(cssX: number, cssY: number, level = 0): THREE.Vector3 {
    const ndc = new THREE.Vector2((cssX / this.cssW) * 2 - 1, -((cssY / this.cssH) * 2 - 1));
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const d = ray.ray.direction;
    const t = (level - ray.ray.origin.y) / (Math.abs(d.y) > 1e-6 ? d.y : -1e-6);
    return ray.ray.origin.clone().addScaledVector(d, Math.max(0, t));
  }

  /**
   * Zooms in (+) or out (−) by steps of 1.25, towards a world point: the body
   * under the pointer, else the ground under it; the point stays put.
   */
  zoomAt(step: number, cssX?: number, cssY?: number, at?: readonly [number, number, number]): void {
    const s = this.aim;
    const dist = Math.max(1.5, Math.min(this.bounds.r * 8 + 20, s.dist / 1.25 ** step));
    const f = dist / s.dist;
    const p = at
      ? new THREE.Vector3(...at)
      : cssX !== undefined && cssY !== undefined
        ? this.groundAt(cssX, cssY, s.y)
        : null;
    if (!p) {
      this.go({ dist }, 160);
      return;
    }
    this.go(
      { dist, x: p.x + (s.x - p.x) * f, y: p.y + (s.y - p.y) * f, z: p.z + (s.z - p.z) * f },
      160,
    );
  }

  /** CSS position of a world point, snapped to whole scene pixels; null off screen or behind. */
  project(x: number, y: number, z: number): [number, number] | null {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) return null;
    const px = Math.floor(((v.x + 1) / 2) * this.lowW);
    const py = Math.floor(((1 - v.y) / 2) * this.lowH);
    return [(px * this.k) / this.dpr, (py * this.k) / this.dpr];
  }

  /** Scene pixels per world unit at the target now. */
  get ppu(): number {
    return this.lowH / (2 * this.state.dist * HALF);
  }

  /** CSS pixels per world unit at the target now. */
  get cssPerUnit(): number {
    return (this.ppu * this.k) / this.dpr;
  }

  /** The pick id under CSS x, y: body + 1, or 0. */
  pick(cssX: number, cssY: number): number {
    const x = Math.floor((cssX * this.dpr) / this.k);
    const y = this.lowH - 1 - Math.floor((cssY * this.dpr) / this.k);
    if (x < 0 || y < 0 || x >= this.lowW || y >= this.lowH) return 0;
    this.renderer.readRenderTargetPixels(this.target, x, y, 1, 1, this.pickBuf, undefined, 1);
    const [r = 0, g = 0, b = 0] = this.pickBuf;
    const id = r + g * 256 + b * 65536;
    return id === LINE_ID ? 0 : id;
  }

  invalidate(): void {
    if (this.scheduled || this.dead) return;
    this.scheduled = requestAnimationFrame(() => {
      this.scheduled = 0;
      this.frame();
    });
  }

  /** Draws one frame now: e2e and screenshots wait on it. */
  frame(): void {
    if (this.dead) return;
    const t = performance.now();
    let moving = false;
    if (this.to && this.from) {
      const f = Math.min(1, (t - this.t0) / this.ms);
      const e = f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
      const a = this.from;
      const b = this.to;
      const mix = (u: number, v: number) => u + (v - u) * e;
      // Distance in log scale: a zoom feels even all the way.
      this.state = {
        yaw: mix(a.yaw, b.yaw),
        pitch: mix(a.pitch, b.pitch),
        dist: Math.exp(mix(Math.log(a.dist), Math.log(b.dist))),
        x: mix(a.x, b.x),
        y: mix(a.y, b.y),
        z: mix(a.z, b.z),
      };
      if (f >= 1) {
        this.state = b;
        this.from = null;
        this.to = null;
      } else moving = true;
    }
    this.place();
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    const u = this.composeMat.uniforms;
    (u.sceneTone as THREE.IUniform).value = this.target.textures[0];
    (u.scenePick as THREE.IUniform).value = this.target.textures[1];
    (u.sceneDepth as THREE.IUniform).value = this.target.depthTexture;
    (u.kPx as THREE.IUniform).value = this.k;
    (u.lowSize as THREE.IUniform).value.set(this.lowW, this.lowH);
    r.render(this.compose, this.flat);
    this.onFrame?.();
    this.frameMs.push(performance.now() - t);
    if (this.frameMs.length > 240) this.frameMs.shift();
    if (moving) this.invalidate();
  }

  /** Puts the camera round its target; the fog takes the far part of what the scene spans. */
  private place(): void {
    const s = this.state;
    const { right, up, back } = this.basis(s.yaw, s.pitch);
    const target = new THREE.Vector3(s.x, s.y, s.z);
    const b = this.bounds;
    const cam = this.camera;
    cam.position.copy(target).addScaledVector(back, s.dist);
    const toCentre = cam.position.distanceTo(new THREE.Vector3(b.x, b.y, b.z));
    cam.aspect = this.lowW / Math.max(1, this.lowH);
    cam.near = Math.max(0.05, s.dist * 0.02);
    cam.far = toCentre + b.r + 4;
    cam.up.copy(up);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    const ppu = this.ppu;
    const still = new THREE.Vector2(0, 0);
    for (const m of this.solidMats) {
      (m.uniforms.panPx as THREE.IUniform).value.copy(still);
      (m.uniforms.camRight as THREE.IUniform).value.copy(right);
      (m.uniforms.rimPx as THREE.IUniform).value = ppu >= 12 ? 2 : 1;
      (m.uniforms.dotsOn as THREE.IUniform).value = ppu >= 8 ? 1 : 0;
    }
    (this.lineMat.uniforms.panPx as THREE.IUniform).value.copy(still);
    const u = this.composeMat.uniforms;
    (u.panPx as THREE.IUniform).value.copy(still);
    (u.nearFar as THREE.IUniform).value.set(cam.near, cam.far);
    (u.fogRange as THREE.IUniform).value.set(toCentre + b.r * 0.1, toCentre + b.r);
  }

  destroy(): void {
    this.dead = true;
    if (this.scheduled) cancelAnimationFrame(this.scheduled);
    for (const name of [...this.meshes.keys()]) this.drop(name);
    this.target.dispose();
    for (const m of this.solidMats) m.dispose();
    this.lineMat.dispose();
    this.composeMat.dispose();
    this.renderer.dispose();
  }
}
