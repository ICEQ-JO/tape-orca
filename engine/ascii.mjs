// Frame -> ASCII. Each character cell samples a 2x4 block of pixels.
// Flat cells take a glyph from a density ramp; cells crossed by an edge take a glyph that
// follows the edge (| / \ _ -), which is what keeps outlines sharp instead of mushy.

export const SX = 2, SY = 4
const RAMP = ' .,:;-=+*oaO#%@'

export function frameToAscii(rgb, cols, rows) {
  const W = cols * SX, n = cols * rows
  const lum = new Float32Array(W * rows * SY)
  for (let i = 0, j = 0; i < lum.length; i++, j += 3) lum[i] = (0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2]) / 255

  // auto-levels: stretch the 2nd..98th percentile so dull videos still have punch
  const hist = new Uint32Array(64)
  for (let i = 0; i < lum.length; i += 3) hist[Math.min(63, (lum[i] * 64) | 0)]++
  const total = Math.ceil(lum.length / 3)
  let acc = 0, lo = 0, hi = 63
  for (let i = 0; i < 64; i++) { acc += hist[i]; if (acc > total * 0.02) { lo = i; break } }
  acc = 0
  for (let i = 63; i >= 0; i--) { acc += hist[i]; if (acc > total * 0.02) { hi = i; break } }
  const l0 = lo / 64, span = Math.max(0.15, (hi + 1) / 64 - l0)

  let chars = ''
  const colors = new Uint8Array(n * 3)
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const x0 = cx * SX, y0 = cy * SY
      let sum = 0, TL = 0, TR = 0, BL = 0, BR = 0, r = 0, g = 0, b = 0
      for (let yy = 0; yy < SY; yy++) {
        for (let xx = 0; xx < SX; xx++) {
          const p = (y0 + yy) * W + x0 + xx
          const v = Math.min(1, Math.max(0, (lum[p] - l0) / span))
          sum += v
          if (yy < SY / 2) { if (xx === 0) TL += v; else TR += v } else { if (xx === 0) BL += v; else BR += v }
          r += rgb[p * 3]; g += rgb[p * 3 + 1]; b += rgb[p * 3 + 2]
        }
      }
      const q = SY / 2                       // samples per quadrant
      TL /= q; TR /= q; BL /= q; BR /= q
      const m = sum / (SX * SY)
      const gx = (TR + BR - TL - BL) / 2, gy = (BL + BR - TL - TR) / 2
      const ds = BR - TL, db = BL - TR      // across a "/" edge, across a "\" edge
      let ch
      if (Math.max(Math.abs(gx), Math.abs(gy), Math.abs(ds) * 0.8, Math.abs(db) * 0.8) > 0.34 && m > 0.06 && m < 0.95) {
        if (Math.abs(ds) > 1.7 * Math.abs(db)) ch = '/'
        else if (Math.abs(db) > 1.7 * Math.abs(ds)) ch = '\\'
        else if (Math.abs(gx) >= Math.abs(gy)) ch = '|'
        else ch = gy < 0 ? '_' : '-'
      } else {
        ch = RAMP[Math.min(RAMP.length - 1, Math.round(Math.pow(m, 0.9) * (RAMP.length - 1)))]
      }
      chars += ch
      const k = (cy * cols + cx) * 3, c = SX * SY
      colors[k] = r / c; colors[k + 1] = g / c; colors[k + 2] = b / c
    }
    if (cy < rows - 1) chars += '\n'
  }
  return { chars, colors }
}

// Braille: every character is a 2x4 grid of dots, so the same samples give 8x the detail.
// Ordered dithering keeps mid-tones readable instead of collapsing to solid or empty cells.
const BIT = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]]       // [row][col]
const BAYER = [[0, 4], [6, 2], [1, 5], [7, 3]].map((r) => r.map((v) => (v + 0.5) / 8))
export function frameToBraille(rgb, cols, rows) {
  const W = cols * SX, H = rows * SY, n = cols * rows
  const lum = new Float32Array(W * H)
  let lo = 1, hi = 0
  for (let i = 0, j = 0; i < lum.length; i++, j += 3) { const v = (0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2]) / 255; lum[i] = v; if (v < lo) lo = v; if (v > hi) hi = v }
  const span = Math.max(0.2, hi - lo)
  let chars = ''
  const colors = new Uint8Array(n * 3)
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let bits = 0, r = 0, g = 0, b = 0
      for (let yy = 0; yy < SY; yy++) for (let xx = 0; xx < SX; xx++) {
        const p = (cy * SY + yy) * W + cx * SX + xx
        const v = Math.pow((lum[p] - lo) / span, 0.85)
        if (v > 0.1 + BAYER[yy][xx] * 0.85) bits |= BIT[yy][xx]
        r += rgb[p * 3]; g += rgb[p * 3 + 1]; b += rgb[p * 3 + 2]
      }
      chars += bits ? String.fromCharCode(0x2800 + bits) : ' '
      const k = (cy * cols + cx) * 3
      colors[k] = r / 8; colors[k + 1] = g / 8; colors[k + 2] = b / 8
    }
    if (cy < rows - 1) chars += '\n'
  }
  return { chars, colors }
}

// Video: plain pixels, one per cell, with a gentle contrast stretch and a little extra colour so
// small, dark music videos still read clearly. The panel scales them up smoothly.
export function frameToPixels(rgb, cols, rows) {
  const n = cols * rows, out = new Uint8Array(n * 3)
  const hist = new Uint32Array(64)
  for (let j = 0; j < n * 3; j += 9) hist[Math.min(63, ((0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2]) / 4) | 0)]++
  const total = Math.ceil(n / 3)
  let acc = 0, lo = 0, hi = 63
  for (let i = 0; i < 64; i++) { acc += hist[i]; if (acc > total * 0.01) { lo = i; break } }
  acc = 0
  for (let i = 63; i >= 0; i--) { acc += hist[i]; if (acc > total * 0.01) { hi = i; break } }
  const l0 = lo * 4, k = 255 / Math.max(96, (hi + 1) * 4 - l0)       // never stretch more than ~2.6x
  for (let j = 0; j < n * 3; j += 3) {
    let r = (rgb[j] - l0) * k, g = (rgb[j + 1] - l0) * k, b = (rgb[j + 2] - l0) * k
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    r = y + (r - y) * 1.18; g = y + (g - y) * 1.18; b = y + (b - y) * 1.18
    out[j] = r < 0 ? 0 : r > 255 ? 255 : r; out[j + 1] = g < 0 ? 0 : g > 255 ? 255 : g; out[j + 2] = b < 0 ? 0 : b > 255 ? 255 : b
  }
  return { chars: '', colors: out }
}

// Resize an RGB frame by averaging the source pixels under each target pixel (nearest when
// growing). The video is decoded once at a fixed size; every look is cut from that, so switching
// between video, ascii and dots never has to restart the decoder.
export function fit(src, SW, SH, W, H) {
  if (W === SW && H === SH) return src
  const out = new Uint8Array(W * H * 3)
  for (let y = 0; y < H; y++) {
    const y0 = Math.floor((y * SH) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * SH) / H))
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor((x * SW) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * SW) / W))
      let r = 0, g = 0, b = 0, n = 0
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0, p = (yy * SW + x0) * 3; xx < x1; xx++, p += 3) { r += src[p]; g += src[p + 1]; b += src[p + 2]; n++ }
      }
      const k = (y * W + x) * 3
      out[k] = r / n; out[k + 1] = g / n; out[k + 2] = b / n
    }
  }
  return out
}
