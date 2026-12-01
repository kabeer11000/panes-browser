/**
 * A baseline JPEG encoder and a downscaler for raw pixels, in plain code so they can run in a worker thread
 * (main/jpegWorker.ts): nativeImage's toJPEG and resize run on the main process, where a full-window picture took
 * about 16 ms to encode, and tab pictures are taken every few seconds.
 *
 * The output matches what Chromium's encoder writes for the same quality: the IJG quality scaling of the standard
 * tables, 4:2:0 chroma, the standard Huffman tables. Written for speed in V8 (typed arrays, no per-pixel calls); the
 * pure-JS encoders on npm were 10 to 50 times slower, slower than encoding on main in the first place.
 */

/** Pixel orders the encoder reads: Electron's toBitmap gives BGRA (Skia's native order on Windows and macOS). */
export type PixelOrder = 'bgra' | 'rgba'

/** Natural (row-major) coefficient index to its place in the zigzag order the file uses. */
const ZIGZAG = Uint8Array.from([
  0, 1, 5, 6, 14, 15, 27, 28, 2, 4, 7, 13, 16, 26, 29, 42, 3, 8, 12, 17, 25, 30, 41, 43, 9, 11, 18,
  24, 31, 40, 44, 53, 10, 19, 23, 32, 39, 45, 52, 54, 20, 22, 33, 38, 46, 51, 55, 60, 21, 34, 37,
  47, 50, 56, 59, 61, 35, 36, 48, 49, 57, 58, 62, 63
])

// The example tables of the standard (ITU T.81 Annex K), in natural order.
const STD_LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99
]
const STD_CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99
]

const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d]
const AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa
]
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77]
const AC_CHROMA_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa
]

/** Scale factors of the AAN DCT, folded into the quantization so the transform itself needs no multiplies by them. */
const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379]

/** A Huffman table as codes and code lengths by symbol. */
interface Huffman {
  code: Uint16Array
  size: Uint8Array
}

function huffman(bits: number[], values: number[]): Huffman {
  const code = new Uint16Array(256)
  const size = new Uint8Array(256)
  let next = 0
  let k = 0
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      code[values[k]] = next++
      size[values[k]] = len
      k++
    }
    next <<= 1
  }
  return { code, size }
}

const DC_LUMA = huffman(DC_LUMA_BITS, DC_VALUES)
const DC_CHROMA = huffman(DC_CHROMA_BITS, DC_VALUES)
const AC_LUMA = huffman(AC_LUMA_BITS, AC_LUMA_VALUES)
const AC_CHROMA = huffman(AC_CHROMA_BITS, AC_CHROMA_VALUES)

interface Quant {
  /** The tables as the file holds them, in zigzag order. */
  luma: Uint8Array
  chroma: Uint8Array
  /** What each natural-order DCT output is multiplied by to quantize it (AAN scaling folded in). */
  lumaMul: Float64Array
  chromaMul: Float64Array
}

/** The IJG scaling of the standard tables (libjpeg's jpeg_quality_scaling), so a quality means what it does there. */
export function quantTable(std: readonly number[], quality: number): Uint8Array {
  const q = Math.min(100, Math.max(1, Math.round(quality)))
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2
  const out = new Uint8Array(64)
  for (let i = 0; i < 64; i++)
    out[ZIGZAG[i]] = Math.min(255, Math.max(1, Math.floor((std[i] * scale + 50) / 100)))
  return out
}

const quants = new Map<number, Quant>()
function quantFor(quality: number): Quant {
  const key = Math.min(100, Math.max(1, Math.round(quality)))
  let q = quants.get(key)
  if (q) return q
  const luma = quantTable(STD_LUMA_Q, key)
  const chroma = quantTable(STD_CHROMA_Q, key)
  const lumaMul = new Float64Array(64)
  const chromaMul = new Float64Array(64)
  for (let row = 0, k = 0; row < 8; row++)
    for (let col = 0; col < 8; col++, k++) {
      const s = AAN[row] * AAN[col] * 8
      lumaMul[k] = 1 / (luma[ZIGZAG[k]] * s)
      chromaMul[k] = 1 / (chroma[ZIGZAG[k]] * s)
    }
  q = { luma, chroma, lumaMul, chromaMul }
  quants.set(key, q)
  return q
}

/**
 * Forward DCT (Arai, Agui and Nakajima) of an 8x8 block in place, then quantized into `out` in zigzag order.
 * Baseline JPEG codes coefficients of at most 10 bits (AC), so they are clamped there (reachable only at quality 100).
 */
function dctQuant(d: Float64Array, mul: Float64Array, out: Int32Array): void {
  for (let o = 0; o < 64; o += 8) {
    const t0 = d[o] + d[o + 7]
    const t7 = d[o] - d[o + 7]
    const t1 = d[o + 1] + d[o + 6]
    const t6 = d[o + 1] - d[o + 6]
    const t2 = d[o + 2] + d[o + 5]
    const t5 = d[o + 2] - d[o + 5]
    const t3 = d[o + 3] + d[o + 4]
    const t4 = d[o + 3] - d[o + 4]
    const t10 = t0 + t3
    const t13 = t0 - t3
    const t11 = t1 + t2
    const t12 = t1 - t2
    d[o] = t10 + t11
    d[o + 4] = t10 - t11
    const z1 = (t12 + t13) * 0.707106781
    d[o + 2] = t13 + z1
    d[o + 6] = t13 - z1
    const s10 = t4 + t5
    const s11 = t5 + t6
    const s12 = t6 + t7
    const z5 = (s10 - s12) * 0.382683433
    const z2 = 0.5411961 * s10 + z5
    const z4 = 1.306562965 * s12 + z5
    const z3 = s11 * 0.707106781
    const z11 = t7 + z3
    const z13 = t7 - z3
    d[o + 5] = z13 + z2
    d[o + 3] = z13 - z2
    d[o + 1] = z11 + z4
    d[o + 7] = z11 - z4
  }
  for (let o = 0; o < 8; o++) {
    const t0 = d[o] + d[o + 56]
    const t7 = d[o] - d[o + 56]
    const t1 = d[o + 8] + d[o + 48]
    const t6 = d[o + 8] - d[o + 48]
    const t2 = d[o + 16] + d[o + 40]
    const t5 = d[o + 16] - d[o + 40]
    const t3 = d[o + 24] + d[o + 32]
    const t4 = d[o + 24] - d[o + 32]
    const t10 = t0 + t3
    const t13 = t0 - t3
    const t11 = t1 + t2
    const t12 = t1 - t2
    d[o] = t10 + t11
    d[o + 32] = t10 - t11
    const z1 = (t12 + t13) * 0.707106781
    d[o + 16] = t13 + z1
    d[o + 48] = t13 - z1
    const s10 = t4 + t5
    const s11 = t5 + t6
    const s12 = t6 + t7
    const z5 = (s10 - s12) * 0.382683433
    const z2 = 0.5411961 * s10 + z5
    const z4 = 1.306562965 * s12 + z5
    const z3 = s11 * 0.707106781
    const z11 = t7 + z3
    const z13 = t7 - z3
    d[o + 40] = z13 + z2
    d[o + 24] = z13 - z2
    d[o + 8] = z11 + z4
    d[o + 56] = z11 - z4
  }
  for (let i = 0; i < 64; i++) {
    const v = d[i] * mul[i]
    let r = v > 0 ? (v + 0.5) | 0 : (v - 0.5) | 0
    if (i > 0) r = r > 1023 ? 1023 : r < -1023 ? -1023 : r
    out[ZIGZAG[i]] = r
  }
}

/** The output, a byte and a bit at a time, growing as it fills. */
class Writer {
  buf: Uint8Array
  pos = 0
  private acc = 0
  private nbits = 0

  constructor(size: number) {
    this.buf = new Uint8Array(size)
  }

  /** Room for `n` more bytes. */
  ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return
    const bigger = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n))
    bigger.set(this.buf.subarray(0, this.pos))
    this.buf = bigger
  }

  byte(b: number): void {
    this.buf[this.pos++] = b
  }

  word(w: number): void {
    this.buf[this.pos++] = w >> 8
    this.buf[this.pos++] = w & 0xff
  }

  bytes(list: ArrayLike<number>): void {
    for (let i = 0; i < list.length; i++) this.buf[this.pos++] = list[i]
  }

  /** The low `len` bits of `value` (16 at most), into the entropy-coded data. */
  bits(value: number, len: number): void {
    const acc = (this.acc << len) | value
    let nbits = this.nbits + len
    const buf = this.buf
    while (nbits >= 8) {
      nbits -= 8
      const b = (acc >>> nbits) & 0xff
      buf[this.pos++] = b
      if (b === 0xff) buf[this.pos++] = 0 // byte stuffing
    }
    this.acc = acc & ((1 << nbits) - 1)
    this.nbits = nbits
  }

  /** Pad the last byte of the entropy-coded data with ones. */
  pad(): void {
    if (this.nbits > 0) this.bits((1 << (8 - this.nbits)) - 1, 8 - this.nbits)
  }
}

/** Huffman-code one quantized block (zigzag order); returns its DC value, which the next block's is coded against. */
function codeBlock(w: Writer, coded: Int32Array, prevDc: number, dc: Huffman, ac: Huffman): number {
  const diff = coded[0] - prevDc
  if (diff === 0) w.bits(dc.code[0], dc.size[0])
  else {
    const cat = 32 - Math.clz32(diff < 0 ? -diff : diff)
    w.bits(dc.code[cat], dc.size[cat])
    w.bits(diff < 0 ? diff + (1 << cat) - 1 : diff, cat)
  }
  let end = 63
  while (end > 0 && coded[end] === 0) end--
  let i = 1
  while (i <= end) {
    let run = 0
    while (coded[i] === 0) {
      run++
      i++
    }
    while (run >= 16) {
      w.bits(ac.code[0xf0], ac.size[0xf0]) // sixteen zeros
      run -= 16
    }
    const v = coded[i]
    const cat = 32 - Math.clz32(v < 0 ? -v : v)
    const sym = (run << 4) | cat
    w.bits(ac.code[sym], ac.size[sym])
    w.bits(v < 0 ? v + (1 << cat) - 1 : v, cat)
    i++
  }
  if (end < 63) w.bits(ac.code[0], ac.size[0]) // end of block
  return coded[0]
}

/**
 * The picture as planes, each padded to whole MCUs by repeating the last row and column: luma (`pw` x `ph`, centred
 * on 0) and Cb and Cr at half size each way (each the average of a 2x2 square).
 */
function toPlanes(
  pixels: Uint8Array,
  width: number,
  height: number,
  order: PixelOrder
): { y: Float32Array; cb: Float32Array; cr: Float32Array; pw: number; ph: number } {
  const rOff = order === 'bgra' ? 2 : 0
  const bOff = order === 'bgra' ? 0 : 2
  const pw = (width + 15) & ~15
  const ph = (height + 15) & ~15
  const cw = pw >> 1
  const y = new Float32Array(pw * ph)
  const cb = new Float32Array(cw * (ph >> 1))
  const cr = new Float32Array(cw * (ph >> 1))
  for (let r = 0; r < ph; r++) {
    const src = (r < height ? r : height - 1) * width * 4
    const yRow = r * pw
    const cRow = (r >> 1) * cw
    let p = src
    for (let c = 0; c < pw; c++) {
      if (c < width) p = src + c * 4 // past the edge: the last pixel again
      const R = pixels[p + rOff]
      const G = pixels[p + 1]
      const B = pixels[p + bOff]
      y[yRow + c] = 0.299 * R + 0.587 * G + 0.114 * B - 128
      const ci = cRow + (c >> 1)
      cb[ci] += -0.042184 * R - 0.082816 * G + 0.125 * B // a quarter of Cb: four pixels are summed
      cr[ci] += 0.125 * R - 0.104672 * G - 0.020328 * B
    }
  }
  return { y, cb, cr, pw, ph }
}

/** An 8x8 block of a plane `stride` wide, from (x, y). */
function gather(
  plane: Float32Array,
  stride: number,
  x: number,
  y: number,
  blk: Float64Array
): void {
  for (let r = 0; r < 8; r++) {
    const from = (y + r) * stride + x
    const to = r * 8
    for (let c = 0; c < 8; c++) blk[to + c] = plane[from + c]
  }
}

/**
 * Encode `width` x `height` pixels (4 bytes each, `order`) as a baseline JPEG of `quality` (1-100). Alpha is ignored:
 * the pictures are of opaque pages.
 */
export function encodeJpeg(
  pixels: Uint8Array,
  width: number,
  height: number,
  quality: number,
  order: PixelOrder = 'bgra'
): Uint8Array {
  if (!(width >= 1 && height >= 1 && width <= 65535 && height <= 65535))
    throw new RangeError(`cannot encode a ${width}x${height} picture`)
  if (pixels.length < width * height * 4) throw new RangeError('too few pixels for the size')
  const q = quantFor(quality)
  const w = new Writer(Math.max(4096, (width * height) >> 2))

  // ---- headers ----
  w.word(0xffd8) // SOI
  w.word(0xffe0) // APP0: JFIF 1.1, no density units
  w.word(16)
  w.bytes([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])
  w.word(0xffdb) // DQT: both tables
  w.word(132)
  w.byte(0)
  w.bytes(q.luma)
  w.byte(1)
  w.bytes(q.chroma)
  w.word(0xffc0) // SOF0: 8 bits, 3 components, Y sampled 2x2, Cb and Cr 1x1 (4:2:0)
  w.word(17)
  w.byte(8)
  w.word(height)
  w.word(width)
  w.bytes([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
  w.word(0xffc4) // DHT: all four tables
  w.word(2 + 4 * 17 + DC_VALUES.length * 2 + AC_LUMA_VALUES.length + AC_CHROMA_VALUES.length)
  for (const [cls, bits, values] of [
    [0x00, DC_LUMA_BITS, DC_VALUES],
    [0x10, AC_LUMA_BITS, AC_LUMA_VALUES],
    [0x01, DC_CHROMA_BITS, DC_VALUES],
    [0x11, AC_CHROMA_BITS, AC_CHROMA_VALUES]
  ] as const) {
    w.byte(cls)
    w.bytes(bits)
    w.bytes(values)
  }
  w.word(0xffda) // SOS
  w.word(12)
  w.bytes([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0])

  // ---- entropy-coded data: one MCU (four luma blocks, then Cb and Cr) at a time ----
  const { y, cb, cr, pw, ph } = toPlanes(pixels, width, height, order)
  const cw = pw >> 1
  const blk = new Float64Array(64)
  const coded = new Int32Array(64)
  let dcY = 0
  let dcCb = 0
  let dcCr = 0
  for (let my = 0; my < ph; my += 16) {
    for (let mx = 0; mx < pw; mx += 16) {
      w.ensure(4096) // an MCU of six blocks codes to well under this, even with every byte stuffed
      for (let b = 0; b < 4; b++) {
        gather(y, pw, mx + (b & 1) * 8, my + (b >> 1) * 8, blk)
        dctQuant(blk, q.lumaMul, coded)
        dcY = codeBlock(w, coded, dcY, DC_LUMA, AC_LUMA)
      }
      gather(cb, cw, mx >> 1, my >> 1, blk)
      dctQuant(blk, q.chromaMul, coded)
      dcCb = codeBlock(w, coded, dcCb, DC_CHROMA, AC_CHROMA)
      gather(cr, cw, mx >> 1, my >> 1, blk)
      dctQuant(blk, q.chromaMul, coded)
      dcCr = codeBlock(w, coded, dcCr, DC_CHROMA, AC_CHROMA)
    }
  }
  w.pad()
  w.ensure(2)
  w.word(0xffd9) // EOI
  return w.buf.slice(0, w.pos)
}

/** The height a picture `width` x `height` gets when made `toWidth` wide (as nativeImage.resize({ width }) does). */
export function heightFor(width: number, height: number, toWidth: number): number {
  return Math.max(1, Math.round((toWidth * height) / width))
}

/**
 * Taps of a one-dimensional resample from `from` to `to` samples: for each output sample, the first input it reads
 * and the weight of each input it reads. Shrinking averages the inputs each output covers (an area average, sharp and
 * free of aliasing, as Skia's 'good' resize); growing interpolates linearly between the two nearest.
 */
function taps(from: number, to: number): { start: Int32Array; count: Int32Array; w: Float64Array } {
  const start = new Int32Array(to)
  const count = new Int32Array(to)
  const weights: number[] = []
  const scale = from / to
  for (let i = 0; i < to; i++) {
    if (scale >= 1) {
      const lo = i * scale
      const hi = lo + scale
      const first = Math.floor(lo)
      const last = Math.min(from - 1, Math.ceil(hi) - 1)
      start[i] = first
      count[i] = last - first + 1
      for (let s = first; s <= last; s++)
        weights.push((Math.min(hi, s + 1) - Math.max(lo, s)) / scale)
    } else {
      const x = Math.min(from - 1, Math.max(0, (i + 0.5) * scale - 0.5))
      const first = Math.min(from - 1, Math.floor(x))
      const f = x - first
      start[i] = first
      if (first + 1 < from && f > 0) {
        count[i] = 2
        weights.push(1 - f, f)
      } else {
        count[i] = 1
        weights.push(1)
      }
    }
  }
  return { start, count, w: Float64Array.from(weights) }
}

/**
 * Resize 4-byte pixels from `sw` x `sh` to `dw` x `dh` (all four channels, in whatever order they come). Separable:
 * rows first into a float buffer, then columns.
 */
export function resizePixels(
  src: Uint8Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number
): Uint8Array {
  if (sw === dw && sh === dh) return src
  const h = taps(sw, dw)
  const v = taps(sh, dh)
  const mid = new Float32Array(dw * sh * 4)
  for (let y = 0; y < sh; y++) {
    const srow = y * sw * 4
    const mrow = y * dw * 4
    let wi = 0
    for (let x = 0; x < dw; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let p = srow + h.start[x] * 4
      for (let k = 0, n = h.count[x]; k < n; k++, p += 4) {
        const wt = h.w[wi++]
        r += src[p] * wt
        g += src[p + 1] * wt
        b += src[p + 2] * wt
        a += src[p + 3] * wt
      }
      const m = mrow + x * 4
      mid[m] = r
      mid[m + 1] = g
      mid[m + 2] = b
      mid[m + 3] = a
    }
  }
  const out = new Uint8Array(dw * dh * 4)
  const acc = new Float64Array(dw * 4)
  let wi = 0
  for (let y = 0; y < dh; y++) {
    acc.fill(0)
    for (let k = 0, n = v.count[y]; k < n; k++) {
      const wt = v.w[wi++]
      const mrow = (v.start[y] + k) * dw * 4
      for (let i = 0; i < dw * 4; i++) acc[i] += mid[mrow + i] * wt
    }
    const orow = y * dw * 4
    for (let i = 0; i < dw * 4; i++) {
      const c = acc[i] + 0.5
      out[orow + i] = c >= 255 ? 255 : c <= 0 ? 0 : c
    }
  }
  return out
}

/**
 * The pixel size of a bitmap of `bytes` bytes (4 per pixel) whose size in DIPs is `width` x `height`: nativeImage's
 * toBitmap gives its 1x representation, which for a picture taken at another scale is that scale's pixels. Null when
 * no whole size fits.
 */
export function bitmapSize(
  bytes: number,
  width: number,
  height: number
): { width: number; height: number } | null {
  if (width < 1 || height < 1 || bytes <= 0 || bytes % 4 !== 0) return null
  if (bytes === width * height * 4) return { width, height }
  const scale = Math.sqrt(bytes / 4 / (width * height))
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  return w * h * 4 === bytes ? { width: w, height: h } : null
}

/** One picture wanted from a bitmap: its quality, and the width it is made first (the shape kept), if any. */
export interface JpegOutput {
  quality: number
  width?: number
}

/**
 * The JPEGs `outputs` asks for, from one BGRA bitmap: each made `width` wide first when that is not the bitmap's own
 * width. What the worker (main/jpegWorker.ts) runs for each job.
 */
export function encodeOutputs(
  pixels: Uint8Array,
  width: number,
  height: number,
  outputs: readonly JpegOutput[]
): Uint8Array[] {
  const resized = new Map<number, Uint8Array>()
  return outputs.map(({ quality, width: to }) => {
    if (to === undefined || to === width) return encodeJpeg(pixels, width, height, quality)
    const w = Math.max(1, Math.round(to))
    const h = heightFor(width, height, w)
    let px = resized.get(w)
    if (!px) {
      px = resizePixels(pixels, width, height, w, h)
      resized.set(w, px)
    }
    return encodeJpeg(px, w, h, quality)
  })
}
