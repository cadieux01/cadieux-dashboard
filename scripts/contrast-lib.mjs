// ============================================================================
// WCAG 2.1 contrast maths for this project's palette.
// ----------------------------------------------------------------------------
// Parses the @theme block of src/index.css and measures text against
// backgrounds, compositing alpha utilities (bg-x-500/20) over the card surface.
//
// Handles BOTH notations, because the project's own overrides are hex while
// Tailwind v4's defaults are oklch(). An earlier version of this tool
// understood only hex and SILENTLY SKIPPED any pair touching an oklch token,
// which meant its "0 failing" quietly excluded them. See contrast-scan.mjs.
// ============================================================================

export function parseTheme(css) {
  const start = css.indexOf('@theme')
  if (start === -1) throw new Error('no @theme block in the stylesheet')
  const theme = css.slice(start, css.indexOf('\n}', start))
  const vars = {}
  for (const m of theme.matchAll(/--color-([a-z]+)-(\d+):\s*([^;]+);/g)) {
    vars[`${m[1]}-${m[2]}`] = m[3].trim()
  }
  return vars
}

const srgb = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)

/** oklch(L% C H) -> [r,g,b] 0-255. Oklab -> LMS -> linear sRGB -> gamma. */
export function oklchToRgb(L, C, H) {
  const h = (H * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3
  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  return [lr, lg, lb].map(v => Math.max(0, Math.min(255, Math.round(srgb(v) * 255))))
}

export function hexToRgb(h) {
  h = h.replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
}

/**
 * Any CSS colour this stylesheet actually uses -> [r,g,b].
 * THROWS on anything it does not understand. That is deliberate: a colour we
 * cannot measure must stop the scan, not be quietly dropped from it.
 */
export function toRgb(value) {
  const v = String(value).trim()
  if (v.startsWith('#')) return hexToRgb(v)
  const ok = v.match(/^oklch\(\s*([\d.]+)%\s+([\d.]*\.?\d+)\s+([\d.]+)\s*\)$/)
  if (ok) return oklchToRgb(Number(ok[1]) / 100, Number(ok[2]), Number(ok[3]))
  throw new Error(`unsupported colour notation: ${v}`)
}

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)

export function contrast(fg, bg) {
  const a = luminance(fg), b = luminance(bg)
  const [hi, lo] = a > b ? [a, b] : [b, a]
  return (hi + 0.05) / (lo + 0.05)
}

export const composite = (fg, alpha, bg) =>
  [0, 1, 2].map(i => Math.round(alpha * fg[i] + (1 - alpha) * bg[i]))

export const toHex = rgb => '#' + rgb.map(x => x.toString(16).padStart(2, '0')).join('')
