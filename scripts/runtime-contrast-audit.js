// ============================================================================
// RUNTIME CONTRAST + TYPE AUDIT — paste into the browser console on any screen.
// ----------------------------------------------------------------------------
// This exists because the static scan (scripts/contrast-scan.mjs) can only see
// Tailwind class pairs. It cannot see an inline backgroundColor, an arbitrary
// value, a colour from a chart library, or a background inherited from an
// ancestor. The partner bars on /admin/overview rendered cream on an inline
// rgb(16,185,129) at 2.28:1 for weeks with the static scan reporting zero.
//
// TWO MISTAKES THIS SCRIPT ENCODES SO THEY ARE NOT REPEATED:
//
//  1. GRADIENT BUTTONS REPORT backgroundColor: transparent. Their colour is in
//     backgroundImage. Walking past them to the page background produced a
//     false "cream on cream, 1.01:1" for the Assign / Sale / Retract buttons,
//     which are in fact dark green and clearly legible. If an ancestor has a
//     background-image, the pair is reported as UNKNOWN_BG, never as a
//     failure — a gradient's effective contrast is not a single number.
//
//  2. AFTER SPA NAVIGATION THE DOM IS STILL THE PREVIOUS PAGE. Measuring
//     immediately returns the old screen's nodes with the new URL, which looks
//     like three different pages scoring identically. audit() therefore waits
//     for two animation frames plus a settle delay, and returns the pathname
//     it actually measured so the caller can check it.
// ============================================================================
window.__audit = async (settleMs = 600) => {
  await new Promise((r) => setTimeout(r, settleMs))
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

  const toRgb = (s) => {
    const m = (s || '').match(/rgba?\(([^)]+)\)/)
    if (!m) return null
    const p = m[1].split(',').map(parseFloat)
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }
  }
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
  const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
  const ratio = (f, b) => { const a = L(f), d = L(b), hi = Math.max(a, d), lo = Math.min(a, d); return (hi + 0.05) / (lo + 0.05) }
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 })

  // Returns {rgb} or {unknown:'gradient'|'image'} — see mistake 1 above.
  const effBg = (el) => {
    let n = el, acc = null
    while (n && n !== document.documentElement) {
      const cs = getComputedStyle(n)
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return { unknown: cs.backgroundImage.startsWith('linear-gradient') || cs.backgroundImage.startsWith('radial-gradient') ? 'gradient' : 'image' }
      const bg = toRgb(cs.backgroundColor)
      if (bg && bg.a > 0) { acc = acc ? over(acc, bg) : bg; if (acc.a >= 1 || bg.a >= 1) return { rgb: acc } }
      n = n.parentElement
    }
    return { rgb: acc || { r: 255, g: 255, b: 255, a: 1 } }
  }

  const fails = [], unknown = [], small = []
  document.querySelectorAll('body *').forEach((el) => {
    const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()
    if (!txt) return
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) return
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    const px = parseFloat(cs.fontSize), w = parseInt(cs.fontWeight) || 400
    if (px < 14) small.push({ t: txt.slice(0, 30), px: Math.round(px) })
    const fg = toRgb(cs.color); if (!fg) return
    const bgr = effBg(el)
    if (bgr.unknown) { unknown.push({ t: txt.slice(0, 30), why: bgr.unknown }); return }
    const bg = bgr.rgb
    const f = fg.a < 1 ? over(fg, bg) : fg
    const need = (px >= 24 || (px >= 18.66 && w >= 700)) ? 3 : 4.5
    const cr = ratio(f, bg)
    if (cr < need) fails.push({ t: txt.slice(0, 34), px: Math.round(px), cr: +cr.toFixed(2), fg: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})` })
  })
  fails.sort((a, b) => a.cr - b.cr)
  const sizes = {}; small.forEach((s) => { sizes[s.px] = (sizes[s.px] || 0) + 1 })
  return { measured: location.pathname, w: innerWidth, fails: fails.length, under14px: small.length, sizes, unknownBg: unknown.length, worst: fails.slice(0, 5), smallest: small.slice(0, 5) }
}
