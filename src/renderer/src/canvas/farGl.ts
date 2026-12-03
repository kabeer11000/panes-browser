/**
 * The board's GPU layer: one WebGL2 canvas under the board's elements that draws sections' fills and every tab card
 * not mounted as an element, as the stylesheet would (see useFarView). One instanced draw of rounded boxes: a fill or
 * a picture from a texture array, an inset ring, the card's layered shadow. A pan or zoom changes three uniforms, never
 * the instances, so it costs the same with 5000 cards as with 5.
 *
 * Pictures live in texture arrays with their own mip levels (made beforehand with a good downscale, see farCells):
 * sampled trilinearly, a card a tenth of its size on screen is smooth, not the speckled shimmer of a large picture
 * drawn small.
 */
import {
  bufferSide,
  CLEAR_BYTES_PER_FRAME,
  COPIES_PER_FRAME,
  growTo,
  LayerCopy,
  slotsFor,
  snapPx,
  type Rgba,
  type Shadow
} from '@shared/farView'
import { packInstance, spansOf, STRIDE, type FarInstance } from '@shared/farPack'

export type { FarInstance }

/** Up to this many outer shadows on a card (the stylesheet's lift has three). */
export const MAX_SHADOWS = 4

export interface FarLook {
  shadows: Shadow[]
  /** The lift under the pointer (canvas.css `.cv .cv-card:hover > .cv-snap`: --lift-2). */
  hoverShadows: Shadow[]
  /** The selection's outline: its colour, its width in css px on screen, its corner radius in board units. */
  sel: Rgba
  selW: number
  selRadius: number
  /** How an asleep card's picture rests: saturation and opacity (canvas.css `.cv-card.asleep`). */
  asleepSat: number
  asleepAlpha: number
}

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aRect;
layout(location=2) in float aRadius;
layout(location=3) in vec4 aFill;
layout(location=4) in vec4 aRing;
layout(location=5) in float aRingW;
layout(location=6) in vec2 aTex;
layout(location=7) in vec2 aFlags;
layout(location=8) in vec2 aUv;
layout(location=9) in float aUnder;
uniform vec3 uView; // x, y (css px), k
uniform float uDpr;
uniform vec2 uRes; // device px
uniform float uPad; // device px the quad reaches past the box (for shadows)
uniform float uPad2; // the same for the hover lift
uniform vec2 uSelGeo; // selection outline width, radius (device px)
out vec2 vP; // device px from the box's centre
flat out vec2 vHalf;
flat out float vRadius;
flat out vec4 vFill;
flat out vec4 vRing;
flat out float vRingW;
flat out vec2 vTex;
flat out vec2 vFlags;
flat out vec2 vUv;
flat out float vId;
flat out float vUnder;
flat out vec2 vOrigin; // the box's top left, on a whole device pixel (where an exact-size picture's first texel goes)
void main() {
  // hidden (its element shows it): nothing to draw, the quad outside the clip space
  if (aFlags.y > 7.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vId = float(gl_InstanceID);
  float s = uView.z * uDpr;
  vec2 c = ((aRect.xy + aRect.zw * 0.5) * uView.z + uView.xy) * uDpr;
  vHalf = aRect.zw * 0.5 * s;
  float pad = max(aFlags.x > 0.5 ? uPad : 1.0, mod(aFlags.y, 4.0) > 1.5 ? uSelGeo.x + 1.0 : 0.0);
  pad = max(pad, aFlags.x > 0.5 ? uPad2 : 0.0);
  vUnder = aUnder * s;
  vOrigin = floor(c - vHalf + 0.5);
  vec2 p = (aCorner * 2.0 - 1.0) * (vHalf + pad);
  // the title row under the box: the quad reaches down over it
  if (aCorner.y > 0.5) p.y += vUnder;
  vP = p;
  vec2 dev = c + p;
  gl_Position = vec4(dev.x / uRes.x * 2.0 - 1.0, 1.0 - dev.y / uRes.y * 2.0, 0.0, 1.0);
  vRadius = aRadius * s;
  vFill = aFill;
  vRing = aRing;
  vRingW = aRingW * s;
  vTex = aTex;
  vFlags = aFlags;
  vUv = aUv;
}`

const FS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vP;
flat in vec2 vHalf;
flat in float vRadius;
flat in vec4 vFill;
flat in vec4 vRing;
flat in float vRingW;
flat in vec2 vTex;
flat in vec2 vFlags;
flat in vec2 vUv;
flat in float vId;
flat in float vUnder;
flat in vec2 vOrigin;
uniform vec2 uRes; // device px
uniform sampler2DArray uT0;
uniform sampler2DArray uT1;
uniform sampler2DArray uT2;
uniform sampler2DArray uT3;
uniform sampler2DArray uT4;
uniform sampler2DArray uT5;
uniform sampler2DArray uT6;
uniform sampler2DArray uT7;
uniform int uShadows;
uniform vec4 uSh[${MAX_SHADOWS}]; // x, y, blur, spread (device px)
uniform vec4 uShC[${MAX_SHADOWS}]; // straight rgba
uniform int uShadows2; // the hover lift, as the three above
uniform vec4 uSh2[${MAX_SHADOWS}];
uniform vec4 uShC2[${MAX_SHADOWS}];
uniform vec4 uHot; // the instance gaining the pointer and its transition (0..1), the one losing it and its own
uniform vec2 uAsleep; // saturation, opacity
uniform vec4 uSel; // straight rgba
uniform vec2 uSelGeo; // width, radius (device px)
uniform float uBias; // mip bias: toward the sharper level, as the page's own picture is drawn
uniform float uDim; // the opacity of what quick find did not find
uniform float uWords; // the board shows its cards' words (not words-off)
out vec4 outColor;

float box(vec2 p, vec2 h, float r) {
  r = min(r, min(h.x, h.y));
  vec2 q = abs(p) - h + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float erf(float x);
vec4 shadows(vec4 g[${MAX_SHADOWS}], vec4 gc[${MAX_SHADOWS}], int n, float r) {
  // outer shadows, the first one on top
  vec4 sh = vec4(0.0);
  for (int i = ${MAX_SHADOWS - 1}; i >= 0; i--) {
    if (i >= n) continue;
    vec4 q = g[i];
    float ds = box(vP - q.xy, vHalf + q.w, r + q.w);
    float a;
    if (q.z > 0.0) a = 0.5 - 0.5 * erf(ds / (q.z * 0.5 * 1.41421356));
    else a = clamp(0.5 - ds, 0.0, 1.0);
    vec4 s = vec4(gc[i].rgb, 1.0) * gc[i].a * a;
    sh = s + sh * (1.0 - s.a);
  }
  return sh;
}
float erf(float x) {
  float a = 0.147;
  float x2 = x * x;
  float t = sqrt(1.0 - exp(-x2 * (1.27323954 + a * x2) / (1.0 + a * x2)));
  return x < 0.0 ? -t : t;
}
vec4 pic(vec2 uv);
float slotSize() {
  int u = int(vTex.x + 0.5);
  if (u == 0) return float(textureSize(uT0, 0).x);
  if (u == 1) return float(textureSize(uT1, 0).x);
  if (u == 2) return float(textureSize(uT2, 0).x);
  if (u == 3) return float(textureSize(uT3, 0).x);
  if (u == 4) return float(textureSize(uT4, 0).x);
  if (u == 5) return float(textureSize(uT5, 0).x);
  if (u == 6) return float(textureSize(uT6, 0).x);
  return float(textureSize(uT7, 0).x);
}
vec4 picLod0(vec2 uv) {
  int u = int(vTex.x + 0.5);
  vec3 c = vec3(uv, vTex.y);
  if (u == 0) return textureLod(uT0, c, 0.0);
  if (u == 1) return textureLod(uT1, c, 0.0);
  if (u == 2) return textureLod(uT2, c, 0.0);
  if (u == 3) return textureLod(uT3, c, 0.0);
  if (u == 4) return textureLod(uT4, c, 0.0);
  if (u == 5) return textureLod(uT5, c, 0.0);
  if (u == 6) return textureLod(uT6, c, 0.0);
  return textureLod(uT7, c, 0.0);
}
/*
 * The box's picture at this pixel. A picture baked at the box's size on screen (to within a pixel) is drawn texel for
 * pixel from the box's whole-pixel corner: a box at a fractional position otherwise samples between texels and every
 * picture comes out half a pixel soft. Any other (scaled while zooming, or past XL) is filtered from its mips.
 */
vec4 boxPic() {
  float S = slotSize();
  vec2 baked = vUv * S;
  vec2 want = vec2(2.0 * vHalf.x, 2.0 * vHalf.y + vUnder);
  if (all(lessThan(abs(baked - want), vec2(1.0)))) {
    vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) - vOrigin;
    return picLod0(clamp(px, vec2(0.5), baked - 0.5) / S);
  }
  vec2 uv = vec2((vP.x + vHalf.x) / (2.0 * vHalf.x), (vP.y + vHalf.y) / (2.0 * vHalf.y + vUnder)) * vUv;
  return pic(uv);
}
vec4 pic(vec2 uv) {
  int u = int(vTex.x + 0.5);
  vec3 c = vec3(uv, vTex.y);
  if (u == 0) return texture(uT0, c, uBias);
  if (u == 1) return texture(uT1, c, uBias);
  if (u == 2) return texture(uT2, c, uBias);
  if (u == 3) return texture(uT3, c, uBias);
  if (u == 4) return texture(uT4, c, uBias);
  if (u == 5) return texture(uT5, c, uBias);
  if (u == 6) return texture(uT6, c, uBias);
  return texture(uT7, c, uBias);
}
void main() {
  float d = box(vP, vHalf, vRadius);
  float cover = clamp(0.5 - d, 0.0, 1.0);
  // the box's own colour: its fill, or its picture
  vec4 c = vFill; // straight
  // the picture, read once: in uniform control flow (vTex is the same across the card), so its mip level is right;
  // the words row below reuses it (a second read there, in a branch on the pixel, picked wrong mips and sparkled)
  vec4 t = vec4(0.0);
  if (vTex.x > -0.5) {
    t = boxPic(); // premultiplied, opaque where drawn
    c = vec4(t.rgb + c.rgb * c.a * (1.0 - t.a), t.a + c.a * (1.0 - t.a));
    c.rgb = c.a > 0.0 ? c.rgb / c.a : c.rgb;
  }
  // under the pointer (or just left it): the hover lift, and an asleep card awake, eased as the stylesheet does
  float hot = abs(vId - uHot.x) < 0.5 ? uHot.y : abs(vId - uHot.z) < 0.5 ? uHot.w : 0.0;
  bool asleep = mod(vFlags.y, 2.0) > 0.5;
  bool selected = mod(vFlags.y, 4.0) > 1.5;
  bool dimmed = mod(vFlags.y, 8.0) > 3.5;
  if (asleep) {
    float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    c.rgb = mix(vec3(l), c.rgb, mix(uAsleep.x, 1.0, hot));
  }
  // an inset ring along the inside of the edge (a section's outline)
  if (vRingW > 0.0) {
    float inRing = clamp(d + vRingW + 0.5, 0.0, 1.0);
    vec4 r = vRing;
    c = vec4(mix(c.rgb * c.a, r.rgb, r.a * inRing), c.a + r.a * inRing * (1.0 - c.a));
    c.rgb = c.a > 0.0 ? c.rgb / c.a : c.rgb;
  }
  vec4 col = vec4(c.rgb * c.a, c.a) * cover; // premultiplied
  if (vFlags.x > 0.5) {
    // outer shadows, outside the box only (as box-shadow)
    vec4 sh = shadows(uSh, uShC, uShadows, vRadius);
    if (hot > 0.0) sh = mix(sh, shadows(uSh2, uShC2, uShadows2, vRadius), hot);
    sh *= 1.0 - cover;
    col = col + sh * (1.0 - col.a);
  }
  if (asleep) col *= mix(uAsleep.y, 1.0, hot);
  // the words in the row under the box, over the lift's shadow, not faded with an asleep picture (as the element's title row is)
  if (vUnder > 0.0 && uWords > 0.5 && vP.y > vHalf.y && vP.y < vHalf.y + vUnder && abs(vP.x) < vHalf.x)
    col = t + col * (1.0 - t.a);
  if (dimmed) col *= uDim;
  if (selected) {
    // outside the box's edge (square to its own radius), as the selection's box-shadow ring
    float ds = box(vP, vHalf, uSelGeo.y);
    float a = clamp(ds + 0.5, 0.0, 1.0) * clamp(uSelGeo.x + 0.5 - ds, 0.0, 1.0);
    vec4 r = vec4(uSel.rgb, 1.0) * uSel.a * a;
    col = r + col * (1.0 - r.a);
  }
  outColor = col;
}`

/** A shader handed to the driver; its status is asked only once the program is linked (see FarGl.ready). */
function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!
  gl.shaderSource(s, src)
  gl.compileShader(s)
  return s
}

/**
 * The context's anisotropic filtering (its extension and the most it allows), asked once per context: getParameter
 * waits for the graphics process to finish everything queued before it, so asked as each array was made it waited for
 * the array's own storage (texStorage3D) to be allocated, seconds on a software GPU with the window's thread held.
 */
const anisoOf = new WeakMap<
  WebGL2RenderingContext,
  { ext: EXT_texture_filter_anisotropic; max: number } | null
>()
function aniso(
  gl: WebGL2RenderingContext
): { ext: EXT_texture_filter_anisotropic; max: number } | null {
  let a = anisoOf.get(gl)
  if (a === undefined) {
    const ext = gl.getExtension('EXT_texture_filter_anisotropic')
    a = ext ? { ext, max: gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number } : null
    anisoOf.set(gl, a)
  }
  return a
}

/** A texture array of square slots, each with its full mip chain. */
export class SlotArray {
  readonly tex: WebGLTexture
  readonly levels: number
  /** One past the highest layer written: a growing array copies no more than this. */
  used = 0
  /** Layers that hold something (a picture, a copy, or cleared): the driver has nothing to clear in them. */
  readonly holds: Uint8Array
  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly size: number,
    readonly count: number
  ) {
    this.levels = Math.floor(Math.log2(size)) + 1
    this.holds = new Uint8Array(count)
    this.tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, this.levels, gl.RGBA8, size, size, count)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    // a picture box is taller than wide but its slot is square: without this the blurrier level of the two is used
    const af = aniso(gl)
    if (af)
      gl.texParameterf(gl.TEXTURE_2D_ARRAY, af.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, af.max))
  }
  /** One slot's picture, level by level (the largest first; each half the one before). */
  put(layer: number, mips: Array<TexImageSource>): void {
    const gl = this.gl
    this.used = Math.max(this.used, layer + 1)
    this.holds[layer] = 1
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    for (let l = 0; l < Math.min(this.levels, mips.length); l++) {
      const s = Math.max(1, this.size >> l)
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        l,
        0,
        0,
        layer,
        s,
        s,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        mips[l]
      )
    }
  }
  /** One layer (every level) into `to` at the same layer, on the GPU, through `fb` (a read framebuffer). */
  copyLayer(to: SlotArray, layer: number, fb: WebGLFramebuffer): void {
    const gl = this.gl
    to.used = Math.max(to.used, layer + 1)
    to.holds[layer] = 1
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, to.tex)
    for (let l = 0; l < this.levels; l++) {
      const s = Math.max(1, this.size >> l)
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, l, layer)
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, l, 0, 0, layer, 0, 0, s, s)
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
  }
  /** Bytes of one layer, every level. */
  get layerBytes(): number {
    let n = 0
    for (let l = 0; l < this.levels; l++) n += Math.max(1, this.size >> l) ** 2 * 4
    return n
  }
  /** Layers `[start, end)` cleared (every level, one write each), from `zeros` (at least the first level's bytes). */
  clearRun(start: number, end: number, zeros: Uint8Array): void {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex)
    // (a typed array into a 3D texture is refused with premultiplying on, which put leaves on)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    for (let l = 0; l < this.levels; l++) {
      const s = Math.max(1, this.size >> l)
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        l,
        0,
        0,
        start,
        s,
        s,
        end - start,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        zeros.subarray(0, s * s * 4 * (end - start))
      )
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    this.holds.fill(1, start, end)
  }
  dispose(): void {
    this.gl.deleteTexture(this.tex)
  }
}

export class FarGl {
  readonly gl: WebGL2RenderingContext
  private prog: WebGLProgram
  private shaders: WebGLShader[]
  private parallel: KHR_parallel_shader_compile | null
  private linked = false
  private vao!: WebGLVertexArrayObject
  private inst!: WebGLBuffer
  private count = 0
  private data = new Float32Array(0)
  private u: Record<string, WebGLUniformLocation | null> = {}
  /** Texture arrays by unit (at most 6). */
  readonly arrays: Array<SlotArray | null> = [null, null, null, null, null, null, null, null]
  /** Arrays growing into a bigger one, a few layers a frame (see stepGrowth), by unit. */
  private growth: Array<{ next: SlotArray; copy: LayerCopy } | null> = []
  /** Pictures for layers past a growing array's new end too: written once it has taken over, by unit and layer. */
  private later: Array<Map<number, { cap: number; min: number; mips: TexImageSource[] }>> = []
  private copyFb: WebGLFramebuffer | null = null
  private zeros = new Uint8Array(0)
  /** A growth started this frame: another waits for the next (one new array a frame), unless it is already full. */
  private startedThisFrame = false
  private look: FarLook = {
    shadows: [],
    asleepSat: 1,
    asleepAlpha: 1,
    hoverShadows: [],
    sel: [0, 0.55, 0.91, 1],
    selW: 1,
    selRadius: 0
  }
  lost = false
  /** Mip bias (negative: sharper); tuned against the elements' own pictures (scripts compare the two). */
  bias = 0
  /** The opacity of instances marked `dim` (quick find's misses), eased by the caller. */
  dim = 1
  /** The board shows its cards' words (not `.cv.words-off`). */
  words = false
  /** The instance under the pointer and its hover transition (0..1), and the one that just left it and its own. */
  hot = new Float32Array([-1, 0, -1, 0])
  private geo1 = new Float32Array(MAX_SHADOWS * 4)
  private col1 = new Float32Array(MAX_SHADOWS * 4)
  private geo2 = new Float32Array(MAX_SHADOWS * 4)
  private col2 = new Float32Array(MAX_SHADOWS * 4)

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      desynchronized: false,
      // the low-power graphics on battery or integrated graphics (main/power.ts stamps data-gpu): asking for the fast
      // one woke a laptop's discrete GPU whenever the board opened, on battery too
      powerPreference:
        document.documentElement.dataset.gpu === 'low-power' ? 'low-power' : 'high-performance'
    })
    if (!gl) throw new Error('no WebGL2')
    this.gl = gl
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      this.lost = true
    })
    aniso(gl) // asked while nothing is queued yet, so it waits for nothing
    // Compiled and linked on the driver's own threads (KHR_parallel_shader_compile): asking for the status, or for a
    // uniform, before it is done waits for it right here, and that held the board's first frames for about a second.
    this.parallel = gl.getExtension('KHR_parallel_shader_compile')
    const p = gl.createProgram()!
    this.shaders = [compile(gl, gl.VERTEX_SHADER, VS), compile(gl, gl.FRAGMENT_SHADER, FS)]
    for (const sh of this.shaders) gl.attachShader(p, sh)
    gl.linkProgram(p)
    this.prog = p
    this.setupBuffers()
  }

  /**
   * Whether the program is linked and the layer can draw: false while the driver still compiles it (without the
   * extension, it waits for it now). Throws when it failed to compile or link.
   */
  ready(): boolean {
    if (this.linked) return true
    const gl = this.gl
    const p = this.prog
    if (this.parallel && !gl.getProgramParameter(p, this.parallel.COMPLETION_STATUS_KHR))
      return false
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const logs = this.shaders.map((sh) => gl.getShaderInfoLog(sh)).filter(Boolean)
      throw new Error([gl.getProgramInfoLog(p), ...logs].filter(Boolean).join(' / ') || 'link')
    }
    for (const n of [
      'uView',
      'uDpr',
      'uRes',
      'uPad',
      'uShadows',
      'uSh',
      'uShC',
      'uShadows2',
      'uSh2',
      'uShC2',
      'uHot',
      'uPad2',
      'uAsleep',
      'uSel',
      'uSelGeo',
      'uBias',
      'uDim',
      'uWords',
      'uT0',
      'uT1',
      'uT2',
      'uT3',
      'uT4',
      'uT5',
      'uT6',
      'uT7'
    ])
      this.u[n] = gl.getUniformLocation(p, n)
    this.linked = true
    return true
  }

  /** The quad's corners and the instance buffer, laid out once (they do not need the program). */
  private setupBuffers(): void {
    const gl = this.gl
    this.vao = gl.createVertexArray()!
    gl.bindVertexArray(this.vao)
    const corner = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, corner)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.inst = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst)
    const B = STRIDE * 4
    const attr = (loc: number, size: number, off: number): void => {
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, B, off * 4)
      gl.vertexAttribDivisor(loc, 1)
    }
    attr(1, 4, 0)
    attr(2, 1, 4)
    attr(3, 4, 5)
    attr(4, 4, 9)
    attr(5, 1, 13)
    attr(6, 2, 14)
    attr(7, 2, 16)
    attr(8, 2, 18)
    attr(9, 1, 20)
    gl.bindVertexArray(null)
  }

  /**
   * A slot's picture into `unit`'s array of `size`-px slots (`cap` slots at most, made with `min` at least). The array
   * holds the slots in use so far and grows as they fill, in the background (stepGrowth), keeping what it holds; made at
   * full size at once, the arrays cost the board's first second about a second of the driver clearing memory a board of
   * fifty cards never uses. Drawn from at once when `drawable` says so; a picture past the end waits for the growth.
   */
  put(
    unit: number,
    size: number,
    layer: number,
    cap: number,
    min: number,
    mips: TexImageSource[]
  ): void {
    let a = this.arrays[unit]
    if (!a || a.size !== size) {
      a?.dispose()
      this.growth[unit]?.next.dispose()
      this.growth[unit] = null
      this.later[unit]?.clear()
      a = this.arrays[unit] = new SlotArray(this.gl, size, slotsFor(layer, cap, min))
    }
    const g = this.growth[unit]
    if (g && layer >= g.next.count) {
      // past even the growing array's end (a burst of pictures): written once it has taken over
      ;(this.later[unit] ??= new Map()).set(layer, { cap, min, mips })
      return
    }
    this.later[unit]?.delete(layer) // an older picture for this layer, still waiting, is not this one
    if (!g && (!this.startedThisFrame || layer >= a.count)) {
      const to = growTo(layer, a.count, cap, min)
      if (to !== null) {
        this.growth[unit] = { next: new SlotArray(this.gl, size, to), copy: new LayerCopy(a.count) }
        this.startedThisFrame = true
      }
    }

    const grow = this.growth[unit]
    const t = grow ? grow.copy.targets(layer) : { old: true, next: false }
    if (t.old) a.put(layer, mips)
    if (t.next) grow!.next.put(layer, mips)
  }

  /** Whether a picture put at `layer` of `unit` is in the array drawn now (not still waiting for it to grow). */
  drawable(unit: number, layer: number): boolean {
    const a = this.arrays[unit]
    return !!a && layer < a.count && !this.later[unit]?.has(layer)
  }

  /**
   * Copy a few layers of each growing array into its bigger one (COPIES_PER_FRAME in all), and let one that has them
   * all take over, then write the pictures that waited for it. True while there is still copying to do.
   */
  stepGrowth(): boolean {
    this.startedThisFrame = false
    let budget = COPIES_PER_FRAME
    let more = false
    for (let unit = 0; unit < this.growth.length; unit++) {
      const g = this.growth[unit]
      const a = this.arrays[unit]
      if (!g || !a) continue
      if (budget > 0) {
        const n = g.copy.step(a.used, a.levels, budget)
        if (n > 0) this.copyFb ??= this.gl.createFramebuffer()
        for (let i = 0; i < n; i++) a.copyLayer(g.next, g.copy.copied++, this.copyFb!)
        budget -= n * a.levels
      }
      if (!g.copy.done(a.used)) {
        more = true
        continue
      }
      // the new array's empty layers cleared a few at a time: drawn from with any left, the driver clears them all at
      // once (150 ms for 2048 small slots)
      if (!g.copy.cleared(g.next.count)) {
        const per = g.next.layerBytes
        const runs = g.copy.clearRuns(
          g.next.count,
          (l) => g.next.holds[l] === 1,
          Math.max(1, Math.floor(CLEAR_BYTES_PER_FRAME / per))
        )
        for (const [start, end] of runs) {
          const need = g.next.size * g.next.size * 4 * (end - start)
          if (this.zeros.length < need) this.zeros = new Uint8Array(need)
          g.next.clearRun(start, end, this.zeros)
        }
        if (!g.copy.cleared(g.next.count)) {
          more = true
          continue
        }
      }
      a.dispose()
      this.arrays[unit] = g.next
      this.growth[unit] = null
      const waiting = this.later[unit]
      if (waiting?.size) {
        this.later[unit] = new Map()
        for (const [layer, w] of waiting) this.put(unit, g.next.size, layer, w.cap, w.min, w.mips)
      }
      if (this.growth[unit] || this.later[unit]?.size) more = true
    }
    return more
  }

  setLook(look: FarLook): void {
    this.look = look
  }

  /** The boxes to draw, bottom first. Only when the list itself changes: a pan or zoom does not call this. */
  setInstances(list: readonly FarInstance[]): void {
    const n = list.length
    if (this.data.length < n * STRIDE) this.data = new Float32Array(Math.ceil(n * 1.25) * STRIDE)
    const d = this.data
    for (let i = 0; i < n; i++) packInstance(d, i, list[i])
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst)
    gl.bufferData(gl.ARRAY_BUFFER, d.subarray(0, n * STRIDE), gl.DYNAMIC_DRAW)
    this.count = n
    this.patched = []
  }

  /** Instances changed by patch since the last flush. */
  private patched: number[] = []
  /**
   * Instance `i` as `it` now, the list otherwise the same (hover, selection, a picture landing): kept to be sent with
   * the next flush, and only if anything in it changed.
   */
  patch(i: number, it: FarInstance): void {
    if (i < this.count && packInstance(this.data, i, it)) this.patched.push(i)
  }
  /** Send the patched instances, a span of the buffer each run of them; how many changed. */
  flush(): number {
    const n = this.patched.length
    if (!n) return 0
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst)
    for (const [lo, hi] of spansOf(this.patched, 8))
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        lo * STRIDE * 4,
        this.data.subarray(lo * STRIDE, (hi + 1) * STRIDE)
      )
    this.patched = []
    return n
  }

  /**
   * Move instances without building them again (glides): [index, x, y] each, only the span they cover sent to the
   * graphics card.
   */
  moveInstances(moves: ReadonlyArray<readonly [number, number, number]>): void {
    if (!moves.length) return
    let lo = Infinity
    let hi = -1
    const d = this.data
    for (const [i, x, y] of moves) {
      if (i >= this.count) continue
      d[i * STRIDE] = x
      d[i * STRIDE + 1] = y
      lo = Math.min(lo, i)
      hi = Math.max(hi, i)
    }
    if (hi < 0) return
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst)
    gl.bufferSubData(gl.ARRAY_BUFFER, lo * STRIDE * 4, d.subarray(lo * STRIDE, (hi + 1) * STRIDE))
  }

  /**
   * Size the drawing buffer for a board box of `cssW` x `cssH`: in steps (bufferSide), so the box changing size by a
   * few pixels a frame does not resize it each time (every resize waits for the graphics process). The canvas is as
   * big as its buffer, one device pixel to one from the board's top left, and the board clips what is over.
   */
  resize(cssW: number, cssH: number, dpr: number): void {
    const c = this.canvas
    const w = bufferSide(Math.max(1, Math.round(cssW * dpr)), c.width)
    const h = bufferSide(Math.max(1, Math.round(cssH * dpr)), c.height)
    if (c.width !== w || c.height !== h) {
      c.width = w
      c.height = h
    }
    const boxW = `${w / dpr}px`
    const boxH = `${h / dpr}px`
    if (c.style.width !== boxW) c.style.width = boxW
    if (c.style.height !== boxH) c.style.height = boxH
  }

  draw(view: { x: number; y: number; k: number }, dpr: number): void {
    if (this.lost || !this.linked) return
    const gl = this.gl
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (this.count === 0) return
    gl.useProgram(this.prog)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.uniform3f(this.u.uView, snapPx(view.x, dpr), snapPx(view.y, dpr), view.k)
    gl.uniform1f(this.u.uDpr, dpr)
    gl.uniform2f(this.u.uRes, this.canvas.width, this.canvas.height)
    const s = view.k * dpr
    const set = (list: Shadow[], geo: Float32Array, col: Float32Array): [number, number] => {
      const sh = list.filter((x) => !x.inset).slice(0, MAX_SHADOWS)
      let pad = 1
      for (let i = 0; i < sh.length; i++) {
        const x = sh[i]
        geo[i * 4] = x.x * s
        geo[i * 4 + 1] = x.y * s
        geo[i * 4 + 2] = x.blur * s
        geo[i * 4 + 3] = x.spread * s
        col.set(x.color, i * 4)
        pad = Math.max(
          pad,
          (Math.max(Math.abs(x.x), Math.abs(x.y)) + x.blur * 1.5 + x.spread) * s + 1
        )
      }
      return [sh.length, pad]
    }
    const [n1, pad1] = set(this.look.shadows, this.geo1, this.col1)
    const [n2, pad2] = set(this.look.hoverShadows, this.geo2, this.col2)
    gl.uniform1i(this.u.uShadows, n1)
    gl.uniform4fv(this.u.uSh, this.geo1)
    gl.uniform4fv(this.u.uShC, this.col1)
    gl.uniform1i(this.u.uShadows2, n2)
    gl.uniform4fv(this.u.uSh2, this.geo2)
    gl.uniform4fv(this.u.uShC2, this.col2)
    gl.uniform1f(this.u.uPad, pad1)
    gl.uniform1f(this.u.uPad2, this.hot[1] > 0 || this.hot[3] > 0 ? pad2 : 0)
    gl.uniform4fv(this.u.uHot, this.hot)
    gl.uniform2f(this.u.uAsleep, this.look.asleepSat, this.look.asleepAlpha)
    gl.uniform1f(this.u.uBias, this.bias)
    gl.uniform1f(this.u.uDim, this.dim)
    gl.uniform1f(this.u.uWords, this.words ? 1 : 0)
    gl.uniform4fv(this.u.uSel, this.look.sel)
    gl.uniform2f(this.u.uSelGeo, this.look.selW * dpr, this.look.selRadius * s)
    for (let i = 0; i < this.arrays.length; i++) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.arrays[i]?.tex ?? this.blank())
      gl.uniform1i(this.u[`uT${i}`], i)
    }
    gl.bindVertexArray(this.vao)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count)
    gl.bindVertexArray(null)
  }

  private empty: WebGLTexture | null = null
  /** A one-pixel array for units with nothing in them (a sampler must have a texture). */
  private blank(): WebGLTexture {
    if (this.empty) return this.empty
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1)
    this.empty = t
    return t
  }

  dispose(): void {
    for (const a of this.arrays) a?.dispose()
    for (const g of this.growth) g?.next.dispose()
    if (this.copyFb) this.gl.deleteFramebuffer(this.copyFb)
    const gl = this.gl
    gl.deleteBuffer(this.inst)
    gl.deleteVertexArray(this.vao)
    gl.deleteProgram(this.prog)
    if (this.empty) gl.deleteTexture(this.empty)
  }
}
