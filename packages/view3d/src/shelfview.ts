import * as THREE from 'three';
import { basis, FOV, OrbitCamera, placeOf, stepOf } from './camera';
import { figureMaterial, figureMesh, SINK_GLSL, SINK_WIDTH } from './figures';
import {
  CORNERS,
  cornersOf,
  GROUND_ID,
  lightOn,
  offOutline,
  type Part,
  type Parts,
  SHELF,
  SHELF_CORNER,
  type ShelfScene,
  WOOD,
} from './shelfscene';
import { BOARD, FLOOR } from './shelves';
import type { Threads } from './threads';
import type { Rgb } from './tone';

/**
 * The renderer of «Стан» (S12 §2, §9.3): the scene is drawn into a target of
 * screen / k (k — physical pixels to a scene pixel, a whole number of units
 * `u`, 07 §2.3), one pass over it outlines what is pressed or under the
 * pointer from the id buffer, dims what is not asked for and fades the far
 * side, and the picture goes onto the screen by the nearest neighbour. Tones are flat: no hatch, dots,
 * dither or dashes (the owner, S12 §5). Frames are drawn on demand only
 * (07 §10.2); no React here (15 §4).
 */

export interface ViewPalette {
  bg: Rgb;
  ink: Rgb;
  pick: Rgb;
  hover: Rgb;
}

/** Bodies to a row of their lookup textures. */
const ROW = 1024;
/** Bookcases with a way to the core on the floor. */
const WAYS = 24;

/** A side of a floor, in its own frame: x along it, z from its edge (0) to its wall (1). */
const PART_VS = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
${SINK_GLSL}
in vec3 position;
in vec3 normal;
in float part;
in vec3 iBase;
in vec2 iTurn;
in vec2 iDim;
in vec3 iTint;
in float iLook;
in float iPick;
out vec3 vNormal;
out vec3 vTint;
out float vPart;
out float vHigh;
out float vPick;
void main() {
#if defined(BAY)
  float z = iDim.x - position.z * ${SHELF.toFixed(3)};
  vec3 p = vec3(position.x * z / 1.7320508, position.y, z);
#elif defined(FIN)
  vec3 p = vec3(position.x, position.y, iDim.x - position.z * ${SHELF_CORNER.toFixed(4)});
#else
  vec3 p = vec3(position.x * iDim.x, position.y * iDim.y, position.z * iDim.x);
#endif
  p = vec3(p.x * iTurn.y + p.z * iTurn.x, p.y, p.z * iTurn.y - p.x * iTurn.x) + iBase;
  p.y -= sunk();
  vNormal = vec3(normal.x * iTurn.y + normal.z * iTurn.x, normal.y, normal.z * iTurn.y - normal.x * iTurn.x);
  vTint = iTint;
  vPart = part;
  vHigh = position.y;
  vPick = iPick;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const PART_FS = /* glsl */ `
precision highp float;
precision highp int;
in vec3 vNormal;
in vec3 vTint;
in float vPart;
in float vHigh;
in float vPick;
uniform vec3 wallTone;
uniform vec3 boardTone;
uniform vec3 shadeTone;
uniform vec3 lightDir;
layout(location = 0) out highp vec4 outTone;
layout(location = 1) out highp vec4 outPick;
void main() {
  int part = int(vPart + 0.5);
  vec3 tone = part == 0 ? wallTone : (part == 1 ? boardTone : vTint);
  /* Under the shelf above it is darker: a flat band, so that the shelves read as deep. */
  if (part == 0 && vHigh > ${(FLOOR - 0.2).toFixed(3)}) tone = mix(tone, shadeTone, 0.55);
  float s = clamp(0.56 + 0.66 * dot(normalize(vNormal), lightDir), 0.4, 1.0);
  outTone = vec4(tone * s, 1.0);
  float pick = floor(vPick + 0.5);
  float r = mod(pick, 256.0);
  float g = mod(floor(pick / 256.0), 256.0);
  outPick = vec4(r, g, floor(pick / 65536.0), 255.0) / 255.0;
}
`;

/** A thread's segment, as wide as asked in scene pixels whatever the distance. */
const THREAD_VS = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 lowSize;
uniform float nearZ;
in vec3 position;
in vec3 iFrom;
in vec3 iTo;
in vec3 iTone;
in float iWidth;
out vec3 vTone;
void main() {
  vec4 a = viewMatrix * vec4(iFrom, 1.0);
  vec4 b = viewMatrix * vec4(iTo, 1.0);
  /* The part behind the lens is cut, or the segment turns inside out. */
  float z = -nearZ * 1.01;
  if (a.z > z && b.z > z) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (a.z > z) a = mix(a, b, (a.z - z) / (a.z - b.z));
  if (b.z > z) b = mix(b, a, (b.z - z) / (b.z - a.z));
  vec4 ca = projectionMatrix * a;
  vec4 cb = projectionMatrix * b;
  vec2 dir = (cb.xy / cb.w - ca.xy / ca.w) * lowSize;
  float l = length(dir);
  dir = l > 1e-4 ? dir / l : vec2(1.0, 0.0);
  vec4 c = position.x < 0.5 ? ca : cb;
  c.xy += vec2(-dir.y, dir.x) * position.y * iWidth / lowSize * c.w;
  vTone = iTone;
  gl_Position = c;
}
`;

const THREAD_FS = /* glsl */ `
precision highp float;
in vec3 vTone;
uniform float strength;
uniform vec3 bgTone;
layout(location = 0) out highp vec4 outTone;
layout(location = 1) out highp vec4 outPick;
void main() {
  outTone = vec4(mix(bgTone, vTone, strength), 1.0);
  outPick = vec4(1.0);
}
`;

const GROUND_VS = /* glsl */ `
precision highp float;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
in vec3 tone;
out vec3 vTone;
void main() {
  vTone = tone;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const GROUND_FS = /* glsl */ `
precision highp float;
in vec3 vTone;
layout(location = 0) out highp vec4 outTone;
layout(location = 1) out highp vec4 outPick;
void main() {
  outTone = vec4(vTone, 1.0);
  outPick = vec4(254.0, 255.0, 255.0, 255.0) / 255.0;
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
uniform highp sampler2D sceneTone;
uniform highp sampler2D scenePick;
uniform highp sampler2D sceneDepth;
uniform highp sampler2D groupTex;
uniform highp sampler2D litTex;
uniform vec2 lowSize;
uniform vec3 inkTone;
uniform vec3 bgTone;
uniform vec3 pickTone;
uniform vec3 hoverTone;
uniform float hoverId;
uniform float pickId;
uniform float dimmed;
uniform vec2 fogRange;
uniform vec2 nearFar;
uniform float fogMax;
out highp vec4 outFrag;

const float LAST = ${GROUND_ID.toFixed(1)};

float idAt(ivec2 p) {
  vec4 v = texelFetch(scenePick, p, 0) * 255.0;
  return floor(v.r + 0.5) + floor(v.g + 0.5) * 256.0 + floor(v.b + 0.5) * 65536.0;
}

ivec2 cell(float id) {
  int b = int(id + 0.5) - 1;
  return ivec2(b % ${ROW}, b / ${ROW});
}

/* Of the set: the body itself, or what stands on its shelves. */
bool of(float id, float set) {
  if (set < 0.5 || id < 0.5 || id >= LAST) return false;
  if (id == set) return true;
  vec2 g = texelFetch(groupTex, cell(id), 0).rg;
  return g.r == set || g.g == set;
}

void main() {
  ivec2 top = ivec2(lowSize) - 1;
  ivec2 p = min(ivec2(gl_FragCoord.xy), top);
  float id = idAt(p);
  vec3 tone = id < 0.5 ? bgTone : texelFetch(sceneTone, p, 0).rgb;
  float d = texelFetch(sceneDepth, p, 0).r;
  bool body = id > 0.5 && id < LAST;
  bool picked = of(id, pickId);
  bool hovered = of(id, hoverId);
  bool ink = false;
  bool pickEdge = false;
  bool hoverEdge = false;
  for (int i = 0; i < 8; i++) {
    int far = i / 4 + 1;
    ivec2 o = (i % 4 == 0 ? ivec2(1, 0) : (i % 4 == 1 ? ivec2(-1, 0) : (i % 4 == 2 ? ivec2(0, 1) : ivec2(0, -1)))) * far;
    ivec2 q = clamp(p + o, ivec2(0), top);
    float n = idAt(q);
    if (n == id || n > LAST) continue;
    if (picked && !of(n, pickId)) pickEdge = true;
    if (far > 1) continue;
    if (hovered && !of(n, hoverId)) hoverEdge = true;
    if (body && d < texelFetch(sceneDepth, q, 0).r) ink = true;
  }
  if (ink) tone = mix(tone, inkTone, 0.72);
  if (id > 0.5 && id <= LAST) {
    if (dimmed > 0.0 && !picked && !hovered) {
      float lit = body ? texelFetch(litTex, cell(id), 0).r : 0.4;
      float k = dimmed * (1.0 - lit);
      tone = mix(tone, mix(vec3(dot(tone, vec3(0.3, 0.59, 0.11))), bgTone, 0.62), k);
    }
    if (!picked) {
      float z = nearFar.x * nearFar.y / (nearFar.y - d * (nearFar.y - nearFar.x));
      float f = clamp((z - fogRange.x) / max(fogRange.y - fogRange.x, 1e-5), 0.0, 1.0) * fogMax;
      tone = mix(tone, bgTone, f);
    }
  }
  if (hoverEdge) tone = hoverTone;
  if (pickEdge) tone = pickTone;
  outFrag = vec4(tone, 1.0);
}
`;

/* The picture on the screen: k by k physical pixels to one of its own. */
const SHOW_FS = /* glsl */ `
precision highp float;
precision highp int;
uniform highp sampler2D picture;
uniform float kPx;
uniform vec2 lowSize;
out highp vec4 outFrag;
void main() {
  ivec2 p = min(ivec2(floor(gl_FragCoord.xy / kPx)), ivec2(lowSize) - 1);
  outFrag = vec4(texelFetch(picture, p, 0).rgb, 1.0);
}
`;

type P3 = readonly [number, number, number];

/** Quads and triangles with a normal and a part each. */
function flatGeometry(faces: readonly (readonly [P3, number, ...P3[]])[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const part: number[] = [];
  for (const [n, p, ...pts] of faces) {
    for (let i = 1; i + 1 < pts.length; i++) {
      for (const v of [pts[0], pts[i], pts[i + 1]] as P3[]) {
        pos.push(...v);
        nrm.push(...n);
        part.push(p);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('part', new THREE.Float32BufferAttribute(part, 1));
  return g;
}

/** 0 the wall, 1 the board, 2 the edge in its owner's tone. */
function partGeometry(part: Part): THREE.BufferGeometry {
  if (part === 'bay') {
    return flatGeometry([
      [[0, 0, 1], 0, [-1, BOARD, 1], [1, BOARD, 1], [1, FLOOR, 1], [-1, FLOOR, 1]],
      [[0, 1, 0], 1, [-1, BOARD, 0], [1, BOARD, 0], [1, BOARD, 1], [-1, BOARD, 1]],
      [[0, 0, 1], 2, [-1, 0, 0], [1, 0, 0], [1, BOARD, 0], [-1, BOARD, 0]],
      [[0, -1, 0], 1, [-1, 0, 0], [-1, 0, 1], [1, 0, 1], [1, 0, 0]],
    ]);
  }
  if (part === 'fin') {
    const w = 0.03;
    return flatGeometry([
      [[0, 0, 1], 2, [-w, BOARD, 0], [w, BOARD, 0], [w, FLOOR, 0], [-w, FLOOR, 0]],
      [[1, 0, 0], 1, [w, BOARD, 0], [w, BOARD, 1], [w, FLOOR, 1], [w, FLOOR, 0]],
      [[-1, 0, 0], 1, [-w, BOARD, 1], [-w, BOARD, 0], [-w, FLOOR, 0], [-w, FLOOR, 1]],
    ]);
  }
  const at = (k: number, y: number): P3 => [CORNERS[k % 6]?.[0] ?? 0, y, CORNERS[k % 6]?.[1] ?? 1];
  const faces: [P3, number, ...P3[]][] = [];
  for (let k = 0; k < 6; k++) {
    const a = ((k + 0.5) * Math.PI) / 3;
    faces.push([[0, 1, 0], 2, [0, 1, 0], at(k, 1), at(k + 1, 1)]);
    faces.push([[Math.sin(a), 0, Math.cos(a)], 2, at(k, 0), at(k + 1, 0), at(k + 1, 1), at(k, 1)]);
  }
  return flatGeometry(faces);
}

const uniform = (m: THREE.RawShaderMaterial, k: string): THREE.IUniform =>
  m.uniforms[k] as THREE.IUniform;

/** What is under the pointer: a pick id, and how far from it on the screen. */
export interface Near {
  id: number;
  px: number;
}

export class ShelfView {
  readonly renderer: THREE.WebGLRenderer;
  readonly cam = new OrbitCamera();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  private readonly stage = new THREE.Scene();
  private readonly compose = new THREE.Scene();
  private readonly flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly target: THREE.WebGLRenderTarget;
  /** The outlined picture in scene pixels, where one of them is more than a physical one. */
  private readonly picture: THREE.WebGLRenderTarget;
  private readonly screen: THREE.Mesh;
  private readonly composeMat: THREE.RawShaderMaterial;
  private readonly showMat: THREE.RawShaderMaterial;
  private readonly figureMat: THREE.RawShaderMaterial;
  private readonly partMats: Record<Part, THREE.RawShaderMaterial>;
  private readonly threadMats: [THREE.RawShaderMaterial, THREE.RawShaderMaterial];
  private readonly groundMat: THREE.RawShaderMaterial;
  private readonly sink: THREE.IUniform = { value: null };
  private sinks = new Float32Array(1);
  private sinkGoal = new Float32Array(1);
  private lit: THREE.DataTexture | null = null;
  private dimGoal = 0;
  private meshes: THREE.Mesh[] = [];
  private threadMeshes: THREE.Mesh[] = [];
  private scene: ShelfScene | null = null;
  /** Physical pixels to a scene pixel. */
  private k = 2;
  private lowW = 1;
  private lowH = 1;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private scheduled = 0;
  private last = 0;
  /** The frame before said that this one follows. */
  private going = false;
  private dead = false;
  private sleeps = false;
  /** The id buffer as it was read, and the view it is of. */
  private ids: Uint8Array = new Uint8Array(4);
  private idsOf = -1;
  private view = 0;
  private reading = false;
  /** Redraw once after async pick readback settles on context restore (NFR-80). */
  private restoring = false;
  /** A scene not drawn yet: the picture, and what is where on it, are the one's before. */
  private fresh = false;
  /** After each frame, `moving` — another one follows: names go with the picture. */
  onFrame: ((moving: boolean) => void) | null = null;
  /** Frames drawn so far: at rest there are none (08 §8.1). */
  drawn = 0;
  /** The picture stands and what is where on it is known. */
  onRest: (() => void) | null = null;
  /** The last frames' CPU time, ms. */
  readonly frameMs: number[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    palette: ViewPalette,
    /** A scene pixel in units `u`. */
    private readonly factor = 1,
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
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      count: 2,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      generateMipmaps: false,
    });
    const depth = new THREE.DepthTexture(1, 1);
    depth.minFilter = THREE.NearestFilter;
    depth.magFilter = THREE.NearestFilter;
    this.target.depthTexture = depth;
    this.picture = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
    const tone = (t: Rgb) => ({ value: new THREE.Vector3(...t) });
    this.figureMat = figureMaterial(palette.bg, this.sink);
    const part = (define: string) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: PART_VS,
        fragmentShader: PART_FS,
        defines: { [define]: 1 },
        side: THREE.DoubleSide,
        uniforms: {
          wallTone: tone(WOOD.wall),
          boardTone: tone(WOOD.board),
          shadeTone: tone(WOOD.shade),
          lightDir: { value: new THREE.Vector3(0, 1, 0) },
          sinkTex: this.sink,
        },
      });
    this.partMats = { bay: part('BAY'), fin: part('FIN'), slab: part('SLAB') };
    const thread = (strength: number, test: boolean) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: THREAD_VS,
        fragmentShader: THREAD_FS,
        side: THREE.DoubleSide,
        depthTest: test,
        depthWrite: false,
        uniforms: {
          lowSize: { value: new THREE.Vector2(1, 1) },
          nearZ: { value: 0.1 },
          strength: { value: strength },
          bgTone: tone(palette.bg),
        },
      });
    // Behind the bookcases a thread is seen too, faint: where it goes is what it is for.
    this.threadMats = [thread(0.38, false), thread(1, true)];
    this.groundMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: GROUND_VS,
      fragmentShader: GROUND_FS,
      side: THREE.DoubleSide,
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
        groupTex: { value: null },
        litTex: { value: null },
        lowSize: { value: new THREE.Vector2(1, 1) },
        inkTone: tone(palette.ink),
        bgTone: tone(palette.bg),
        pickTone: tone(palette.pick),
        hoverTone: tone(palette.hover),
        hoverId: { value: 0 },
        pickId: { value: 0 },
        dimmed: { value: 0 },
        fogRange: { value: new THREE.Vector2(0.5, 1) },
        nearFar: { value: new THREE.Vector2(0.1, 100) },
        fogMax: { value: 0.5 },
      },
    });
    this.showMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: COMPOSE_VS,
      fragmentShader: SHOW_FS,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        picture: { value: this.picture.texture },
        kPx: { value: 2 },
        lowSize: { value: new THREE.Vector2(1, 1) },
      },
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    );
    this.screen = new THREE.Mesh(tri, this.composeMat);
    this.screen.frustumCulled = false;
    this.compose.add(this.screen);
  }

  /** The canvas's CSS size and the DPR: a scene pixel is `factor · u` physical ones. */
  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr;
    this.k = this.factor * Math.max(1, Math.round(dpr));
    const W = Math.max(1, Math.round(this.cssW * dpr));
    const H = Math.max(1, Math.round(this.cssH * dpr));
    this.renderer.setSize(W, H, false);
    this.canvas.style.width = `${W / dpr}px`;
    this.canvas.style.height = `${H / dpr}px`;
    this.lowW = Math.ceil(W / this.k);
    this.lowH = Math.ceil(H / this.k);
    this.target.setSize(this.lowW, this.lowH);
    this.picture.setSize(this.k > 1 ? this.lowW : 1, this.k > 1 ? this.lowH : 1);
    this.cam.width = this.cssW;
    this.cam.height = this.cssH;
    this.idsOf = -1;
    this.invalidate();
  }

  setScene(s: ShelfScene): void {
    for (const m of this.meshes) {
      this.stage.remove(m);
      m.geometry.dispose();
    }
    this.meshes = [];
    this.scene = s;
    this.fresh = true;
    const add = (m: THREE.Mesh) => {
      m.frustumCulled = false;
      this.meshes.push(m);
      this.stage.add(m);
    };
    add(this.ground(s));
    for (const part of ['bay', 'fin', 'slab'] as const) {
      if (s.parts[part].count) add(this.partMesh(part, s.parts[part]));
    }
    for (const { shape, f, tower } of s.shapes) add(figureMesh(shape, f, tower, this.figureMat));
    const towers = s.shelves.towers.length;
    const rows = Math.max(1, Math.ceil(towers / SINK_WIDTH));
    this.sinks = new Float32Array(rows * SINK_WIDTH);
    this.sinkGoal = new Float32Array(rows * SINK_WIDTH);
    this.dropTables();
    this.sink.value = this.table(this.sinks, SINK_WIDTH, rows, THREE.RedFormat, THREE.FloatType);
    const n = s.model.x.count;
    const high = Math.max(1, Math.ceil(n / ROW));
    const groups = new Float32Array(ROW * high * 2);
    groups.set(s.groups);
    uniform(this.composeMat, 'groupTex').value = this.table(
      groups,
      ROW,
      high,
      THREE.RGFormat,
      THREE.FloatType,
    );
    this.lit = this.table(
      new Uint8Array(ROW * high),
      ROW,
      high,
      THREE.RedFormat,
      THREE.UnsignedByteType,
    );
    uniform(this.composeMat, 'litTex').value = this.lit;
    this.cam.reach = { r: s.radius, y: s.height };
    this.invalidate();
  }

  /** The tables of the scene before: a space that changes makes them anew each time. */
  private dropTables(): void {
    for (const k of ['groupTex', 'litTex'])
      (uniform(this.composeMat, k).value as THREE.Texture | null)?.dispose();
    (this.sink.value as THREE.Texture | null)?.dispose();
  }

  private table(
    data: Float32Array | Uint8Array,
    w: number,
    h: number,
    format: THREE.PixelFormat,
    type: THREE.TextureDataType,
  ): THREE.DataTexture {
    const t = new THREE.DataTexture(data, w, h, format, type);
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  }

  /**
   * The floor of the whole place: a round platform, the core's light on it and
   * a way from the core to each bookcase, a darker patch under each.
   */
  private ground(s: ShelfScene): THREE.Mesh {
    const pos: number[] = [];
    const tone: number[] = [];
    const disc = (x: number, y: number, z: number, r: number, sides: number, t: Rgb) => {
      for (let k = 0; k < sides; k++) {
        const [a, b] = [(k / sides) * Math.PI * 2, ((k + 1) / sides) * Math.PI * 2];
        pos.push(
          x,
          y,
          z,
          x + Math.sin(a) * r,
          y,
          z + Math.cos(a) * r,
          x + Math.sin(b) * r,
          y,
          z + Math.cos(b) * r,
        );
        for (let i = 0; i < 3; i++) tone.push(...t);
      }
    };
    disc(0, 0, 0, s.radius, 48, WOOD.ground);
    const cases = s.shelves.towers.filter((t) => t.top !== 0);
    const core = s.shelves.towers.find((t) => t.top === 0)?.radius ?? 0;
    // The middle is a step darker: the ring the bookcases stand on is seen as a ring.
    const inner = cases.reduce(
      (r, t) => Math.min(r, Math.hypot(t.x, t.z) - t.radius - 1),
      s.radius - 1,
    );
    if (inner > core) disc(0, 0.004, 0, inner, 48, WOOD.middle);
    // More ways than these would be one bright spot.
    if (cases.length <= WAYS) {
      for (const t of cases) {
        const far = Math.hypot(t.x, t.z);
        const [ax, az] = [t.x / far, t.z / far];
        const w = 0.16;
        const at = (r: number, e: number): P3 => [ax * r - az * e * w, 0.008, az * r + ax * e * w];
        const [a, b, c, d] = [at(core, -1), at(far, -1), at(far, 1), at(core, 1)];
        for (const v of [a, b, c, a, c, d]) {
          pos.push(...v);
          tone.push(...lightOn(WOOD.middle, 0.13));
        }
      }
    }
    // The core's light falls round its platform in flat steps.
    const reach = Math.min(1, Math.max(0.3, inner - core) / 3);
    [0.05, 0.1, 0.17].forEach((k, i) => {
      const r = core * 1.03 + (2.2 - i * 0.75) * reach;
      disc(0, 0.01 + i * 0.002, 0, r, 6, lightOn(WOOD.middle, k));
    });
    for (const t of cases) disc(t.x, 0.018, t.z, t.radius * 1.03 + 0.45, 6, WOOD.shade);
    // Its rim, seen from the side.
    for (let k = 0; k < 48; k++) {
      const [a, b] = [(k / 48) * Math.PI * 2, ((k + 1) / 48) * Math.PI * 2];
      const p = (w: number, y: number): P3 => [Math.cos(w) * s.radius, y, Math.sin(w) * s.radius];
      for (const v of [p(a, 0), p(b, 0), p(b, -0.4), p(a, 0), p(b, -0.4), p(a, -0.4)]) {
        pos.push(...v);
        tone.push(...WOOD.wall);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('tone', new THREE.Float32BufferAttribute(tone, 3));
    return new THREE.Mesh(g, this.groundMat);
  }

  private partMesh(part: Part, p: Parts): THREE.Mesh {
    const g = new THREE.InstancedBufferGeometry();
    const base = partGeometry(part);
    for (const a of ['position', 'normal', 'part']) g.setAttribute(a, base.getAttribute(a));
    g.setAttribute('iBase', new THREE.InstancedBufferAttribute(p.base, 3));
    g.setAttribute('iTurn', new THREE.InstancedBufferAttribute(p.turn, 2));
    g.setAttribute('iDim', new THREE.InstancedBufferAttribute(p.dim, 2));
    g.setAttribute('iTint', new THREE.InstancedBufferAttribute(p.tint, 3));
    g.setAttribute('iLook', new THREE.InstancedBufferAttribute(p.look, 1));
    g.setAttribute('iPick', new THREE.InstancedBufferAttribute(p.pick, 1));
    g.setAttribute('iTower', new THREE.InstancedBufferAttribute(p.tower, 1));
    g.instanceCount = p.count;
    return new THREE.Mesh(g, this.partMats[part]);
  }

  /** `through` — where they go behind something they are seen too, faint. */
  setThreads(t: Threads | null, through = true): void {
    for (const m of this.threadMeshes) this.stage.remove(m);
    this.threadMeshes[0]?.geometry.dispose();
    this.threadMeshes = [];
    if (t?.count) {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          [0, -1, 0, 1, -1, 0, 1, 1, 0, 0, -1, 0, 1, 1, 0, 0, 1, 0],
          3,
        ),
      );
      const ends = new THREE.InstancedInterleavedBuffer(t.ends, 6);
      g.setAttribute('iFrom', new THREE.InterleavedBufferAttribute(ends, 3, 0));
      g.setAttribute('iTo', new THREE.InterleavedBufferAttribute(ends, 3, 3));
      g.setAttribute('iTone', new THREE.InstancedBufferAttribute(t.tone, 3));
      g.setAttribute('iWidth', new THREE.InstancedBufferAttribute(t.width, 1));
      g.instanceCount = t.count;
      this.threadMats.forEach((m, i) => {
        if (i === 0 && !through) return;
        const mesh = new THREE.Mesh(g, m);
        mesh.frustumCulled = false;
        mesh.renderOrder = 10 + i;
        this.threadMeshes.push(mesh);
        this.stage.add(mesh);
      });
    }
    this.invalidate();
  }

  /** What stays bright: 0…255 to a body; null — everything. */
  setLit(lit: Uint8Array | null): void {
    this.dimGoal = lit ? 1 : 0;
    const t = this.lit;
    if (lit && t?.image.data) {
      (t.image.data as unknown as Uint8Array).set(lit);
      t.needsUpdate = true;
    }
    this.invalidate();
  }

  setMarks(hoverId: number, pickId: number): void {
    const [h, p] = [uniform(this.composeMat, 'hoverId'), uniform(this.composeMat, 'pickId')];
    if (h.value === hoverId && p.value === pickId) return;
    h.value = hoverId;
    p.value = pickId;
    this.invalidate();
  }

  /** Bookcases out of the way: 1 — down in the ground. */
  setSunk(sunk: (tower: number) => boolean): void {
    const towers = this.scene?.shelves.towers ?? [];
    let moved = false;
    towers.forEach((t, i) => {
      // As the list keeps it: compared with the height itself it would differ each time, a frame asking for the next.
      const goal = Math.fround(sunk(i) ? t.height : 0);
      if (this.sinkGoal[i] === goal) return;
      this.sinkGoal[i] = goal;
      moved = true;
    });
    if (moved) this.invalidate();
  }

  /** How far down a bookcase is now. */
  sunkBy(tower: number): number {
    return this.sinks[tower] ?? 0;
  }

  /** CSS position of a world point; null behind the lens. */
  project(x: number, y: number, z: number): [number, number] | null {
    const v = new THREE.Vector3(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z > -this.camera.near) return null;
    v.applyMatrix4(this.camera.projectionMatrix);
    return [((v.x + 1) / 2) * this.cssW, ((1 - v.y) / 2) * this.cssH];
  }

  /** CSS pixels to a world unit at a world point; 0 behind the lens. */
  scaleAt(x: number, y: number, z: number): number {
    const e = this.camera.matrixWorldInverse.elements;
    const depth = -(
      (e[2] as number) * x +
      (e[6] as number) * y +
      (e[10] as number) * z +
      (e[14] as number)
    );
    return depth > this.camera.near ? 1 / this.cam.perPx(depth) : 0;
  }

  /** A body's box on the screen, CSS: left, top, right, bottom. */
  boxOf(body: number, whole: boolean): [number, number, number, number] | null {
    const c = this.cornersAt(body, whole);
    if (!c?.length) return null;
    const [xs, ys] = [c.map((p) => p[0]), c.map((p) => p[1])];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  /** CSS px from a point to a body's own figure, a folder's apart from its shelf; 0 — on it. */
  toFigure(body: number, cssX: number, cssY: number): number {
    const c = this.cornersAt(body, false);
    return c?.length ? offOutline(c, cssX, cssY) : Infinity;
  }

  /** The corners of what a body is, on the screen; null — some of them are behind the lens. */
  private cornersAt(body: number, whole: boolean): [number, number][] | null {
    const s = this.scene;
    if (!s) return null;
    const down = this.sunkBy(s.shelves.tower[body] ?? -1);
    const c = cornersOf(s, body, whole, this.cam.at.yaw);
    const out: [number, number][] = [];
    for (let i = 0; i + 2 < c.length; i += 3) {
      const p = this.project(c[i] as number, (c[i + 1] as number) - down, c[i + 2] as number);
      if (!p) return null;
      out.push(p);
    }
    return out;
  }

  /** From the eye through CSS x, y. */
  rayAt(cssX: number, cssY: number): { eye: P3; way: P3 } {
    const ndc = new THREE.Vector2((cssX / this.cssW) * 2 - 1, 1 - (cssY / this.cssH) * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const { origin: o, direction: d } = ray.ray;
    return { eye: [o.x, o.y, o.z], way: [d.x, d.y, d.z] };
  }

  /** The point of the ground, or of a level above it, under CSS x, y. */
  pointAt(cssX: number, cssY: number, level: number): [number, number, number] {
    const { eye, way } = this.rayAt(cssX, cssY);
    const far = (this.scene?.radius ?? 40) * 3;
    const k = way[1] < -1e-4 ? Math.min(far, (level - eye[1]) / way[1]) : far;
    return [eye[0] + way[0] * k, Math.max(0, eye[1] + way[1] * k), eye[2] + way[2] * k];
  }

  /** Is what is where on the picture known without asking the graphics card. */
  get known(): boolean {
    return !this.fresh && this.idsOf === this.view;
  }

  private readIds(): void {
    if (this.fresh) this.frame();
    const need = this.lowW * this.lowH * 4;
    if (this.ids.length !== need) this.ids = new Uint8Array(need);
    this.renderer.readRenderTargetPixels(
      this.target,
      0,
      0,
      this.lowW,
      this.lowH,
      this.ids,
      undefined,
      1,
    );
    this.idsOf = this.view;
  }

  private idAt(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.lowW || y >= this.lowH) return 0;
    const i = ((this.lowH - 1 - y) * this.lowW + x) * 4;
    const d = this.ids;
    if (i + 2 >= d.length) return 0;
    const id = (d[i] as number) + (d[i + 1] as number) * 256 + (d[i + 2] as number) * 65536;
    return id >= GROUND_ID ? 0 : id;
  }

  /** The pick id right under CSS x, y: body + 1, or 0. */
  pick(cssX: number, cssY: number): number {
    if (!this.known) this.readIds();
    const k = this.dpr / this.k;
    return this.idAt(Math.floor(cssX * k), Math.floor(cssY * k));
  }

  /** Every pick id within `r` CSS pixels of a point, with how near it comes. */
  around(cssX: number, cssY: number, r: number): Near[] {
    if (!this.known) this.readIds();
    const k = this.dpr / this.k;
    const [cx, cy, rr] = [cssX * k, cssY * k, r * k];
    const best = new Map<number, number>();
    for (let y = Math.floor(cy - rr); y <= cy + rr; y++) {
      for (let x = Math.floor(cx - rr); x <= cx + rr; x++) {
        const id = this.idAt(x, y);
        if (!id) continue;
        const d = Math.hypot(
          Math.max(0, Math.abs(x + 0.5 - cx) - 0.5),
          Math.max(0, Math.abs(y + 0.5 - cy) - 0.5),
        );
        if (d <= rr && d < (best.get(id) ?? Infinity)) best.set(id, d);
      }
    }
    return [...best].map(([id, d]) => ({ id, px: d / k }));
  }

  /** Out of sight: nothing is drawn until it is awake again. */
  set asleep(on: boolean) {
    if (this.sleeps === on) return;
    this.sleeps = on;
    if (on && this.scheduled) {
      cancelAnimationFrame(this.scheduled);
      this.scheduled = 0;
    }
    // What it was in the middle of goes on from where it was, however long it slept.
    this.going = false;
    if (!on) this.invalidate();
  }

  /** All of it anew: the graphics card has lost what it had. */
  redraw(): void {
    this.view++;
    this.reading = false;
    this.restoring = true;
    this.invalidate();
  }

  invalidate(): void {
    if (this.scheduled || this.dead || this.sleeps) return;
    this.scheduled = requestAnimationFrame(() => {
      this.scheduled = 0;
      this.frame();
    });
  }

  /** Waits for the graphics card: a frame measure counts its time too. */
  finish(): void {
    this.renderer.readRenderTargetPixels(this.target, 0, 0, 1, 1, new Uint8Array(4), undefined, 1);
  }

  /** Moves on and draws one frame now. */
  frame(): void {
    if (this.dead) return;
    const t = performance.now();
    const dt = stepOf(t, this.last, this.going);
    this.last = t;
    let moving = this.cam.update(dt);
    const near = this.cam.calm ? 1 : 1 - Math.exp(-dt * 13);
    let sinking = false;
    for (let i = 0; i < this.sinks.length; i++) {
      const gap = (this.sinkGoal[i] as number) - (this.sinks[i] as number);
      if (!gap) continue;
      sinking = true;
      this.sinks[i] =
        Math.abs(gap) < 0.01
          ? (this.sinkGoal[i] as number)
          : (this.sinks[i] as number) + gap * near;
    }
    if (sinking && this.sink.value) (this.sink.value as THREE.DataTexture).needsUpdate = true;
    const dim = uniform(this.composeMat, 'dimmed');
    const gap = this.dimGoal - dim.value;
    if (gap) dim.value = Math.abs(gap) < 0.02 ? this.dimGoal : dim.value + gap * near;
    moving = moving || sinking || gap !== 0;
    if (moving || this.fresh) this.view++;
    this.fresh = false;
    this.place();
    this.draw();
    this.drawn++;
    this.frameMs.push(performance.now() - t);
    if (this.frameMs.length > 240) this.frameMs.shift();
    this.going = moving;
    this.onFrame?.(moving);
    if (moving) this.invalidate();
    else this.settle();
  }

  private draw(): void {
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.stage, this.camera);
    const m = this.composeMat;
    uniform(m, 'sceneTone').value = this.target.textures[0];
    uniform(m, 'scenePick').value = this.target.textures[1];
    uniform(m, 'sceneDepth').value = this.target.depthTexture;
    uniform(m, 'lowSize').value.set(this.lowW, this.lowH);
    // Outlines are looked for once to a scene pixel, not to each physical one of it.
    const twice = this.k > 1;
    r.setRenderTarget(twice ? this.picture : null);
    this.screen.material = m;
    r.render(this.compose, this.flat);
    if (!twice) return;
    r.setRenderTarget(null);
    uniform(this.showMat, 'kPx').value = this.k;
    uniform(this.showMat, 'lowSize').value.set(this.lowW, this.lowH);
    this.screen.material = this.showMat;
    r.render(this.compose, this.flat);
  }

  /** The picture stands: its ids are read once, off the drawing path. */
  private settle(): void {
    if (this.known) {
      this.onRest?.();
      return;
    }
    if (this.reading) return;
    this.reading = true;
    const of = this.view;
    const [w, h] = [this.lowW, this.lowH];
    const buf = this.ids.length === w * h * 4 ? this.ids : new Uint8Array(w * h * 4);
    this.renderer
      .readRenderTargetPixelsAsync(this.target, 0, 0, w, h, buf, undefined, 1)
      .then(() => {
        this.reading = false;
        if (this.dead) return;
        if (of !== this.view || w !== this.lowW || h !== this.lowH) {
          if (!this.scheduled) this.settle();
          return;
        }
        this.ids = buf;
        this.idsOf = of;
        if (this.restoring) {
          this.restoring = false;
          // Re-present once after the async PBO readback finishes so WebKit's
          // non-preserved drawing buffer is not left cleared by readback GL calls (NFR-80).
          this.invalidate();
        }
        this.onRest?.();
      })
      .catch(() => {
        this.reading = false;
        if (this.restoring && !this.dead) {
          this.restoring = false;
          this.invalidate();
        }
      });
  }

  /** Puts the lens where the camera says. */
  private place(): void {
    const v = this.cam.at;
    const { right, up } = basis(v.yaw, v.pitch);
    const { at, eye } = placeOf(v);
    const c = this.camera;
    c.position.set(...eye);
    c.up.set(...up);
    c.lookAt(...at);
    c.aspect = this.lowW / Math.max(1, this.lowH);
    const s = this.scene;
    const toMiddle = Math.hypot(c.position.x, c.position.z);
    const span = (s?.radius ?? 20) + (s?.height ?? 4);
    c.near = Math.max(0.05, v.dist * 0.04);
    c.far = toMiddle + span + c.position.y + 4;
    // A panel at the right: the picture's middle goes to the middle of what is left.
    const cut = this.cam.inset * (this.dpr / this.k);
    if (cut > 0.5)
      c.setViewOffset(this.lowW, this.lowH, Math.round(cut / 2), 0, this.lowW, this.lowH);
    else c.clearViewOffset();
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
    // The light stands over the viewer's left shoulder: near faces are lit, right ones shaded.
    const l = new THREE.Vector3(
      -0.5 * right[0] + 0.55 * Math.sin(v.yaw),
      0.72,
      -0.5 * right[2] + 0.55 * Math.cos(v.yaw),
    ).normalize();
    for (const m of [this.figureMat, ...Object.values(this.partMats)])
      uniform(m, 'lightDir').value.copy(l);
    for (const m of this.threadMats) {
      uniform(m, 'lowSize').value.set(this.lowW, this.lowH);
      uniform(m, 'nearZ').value = c.near;
    }
    uniform(this.composeMat, 'nearFar').value.set(c.near, c.far);
    const far = Math.max(v.dist * 1.15, toMiddle);
    uniform(this.composeMat, 'fogRange').value.set(far, far + (s?.radius ?? 20) * 1.1);
  }

  destroy(): void {
    this.dead = true;
    if (this.scheduled) cancelAnimationFrame(this.scheduled);
    this.setThreads(null);
    for (const m of this.meshes) m.geometry.dispose();
    this.screen.geometry.dispose();
    this.dropTables();
    this.target.dispose();
    this.picture.dispose();
    for (const m of [
      this.figureMat,
      this.groundMat,
      this.composeMat,
      this.showMat,
      ...Object.values(this.partMats),
      ...this.threadMats,
    ])
      m.dispose();
    this.renderer.dispose();
    // A browser holds few contexts at once: a closed space gives its own back now, not some day.
    this.renderer.forceContextLoss();
  }
}
