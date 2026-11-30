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
//  1. GRADIENTS AND TINTS. Gradient buttons report backgroundColor:
//     transparent, so walking past them produced a false "cream on cream,
//     1.01:1". The first fix DECLINED anything with a background-image — and
//     that hid real failures: the body's own faint radial wash sits behind
//     nearly every node, so 163 nodes on /admin/cta went unscored, including
//     KPI text at 2.28:1. Now: the body wash resolves to --app-bg (its tints
//     are 5% and 18% and fade to transparent); a gradient on an element is
//     scored against its WORST stop; and every colour is parsed by painting a
//     pixel, because Tailwind v4 serialises tints as oklab(... / 0.08), which
//     an rgba()-only parser silently dropped. Cumulative `opacity` is applied
//     to the text. Disabled controls are exempt (WCAG 1.4.3) but COUNTED.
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
  // Wait out running animations too. The drilldown pages fade in, and since
  // the audit models opacity, measuring mid-fade failed EVERY node: one run
  // on /admin/agent/a1 reported 264 failures that were 0 a second later.
  // Capped at 3s so a looping animation cannot hang the audit.
  const running = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)
  if (running.length) await Promise.race([Promise.all(running.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 3000))])

  // ANY CSS colour -> sRGB + alpha, by painting one pixel and reading it back.
  // Tailwind v4 serialises opacity-modified colours as oklab(... / 0.08) in
  // getComputedStyle, and an rgba()-only regex silently returned null for
  // them — so every translucent tint in the app was skipped and the text was
  // scored against the bare page. That made earlier zeros optimistic.
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = 1
  const cx = cvs.getContext('2d', { willReadFrequently: true })
  const cache = new Map()
  const toRgb = (s) => {
    if (!s || s === 'transparent' || s === 'rgba(0, 0, 0, 0)') return null
    if (cache.has(s)) return cache.get(s)
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = s
    cx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = cx.getImageData(0, 0, 1, 1).data
    const out = a === 0 ? null : { r, g, b, a: a / 255 }
    cache.set(s, out); return out
  }
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
  const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
  const ratio = (f, b) => { const a = L(f), d = L(b), hi = Math.max(a, d), lo = Math.min(a, d); return (hi + 0.05) / (lo + 0.05) }
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 })

  // Background resolution. Three cases, each measured — nothing is declined
  // any more, because declining is how 163 nodes on /admin/cta went unscored:
  //
  //   1. The BODY wash. index.css paints body with two faint radial tints
  //      (5% green, 18% cream, both fading to transparent) over --app-bg. Text
  //      that reaches body without an opaque ancestor is on --app-bg to within
  //      a few percent, so body resolves to its backgroundColor. Treating the
  //      wash as "unknown" is what made the earlier counts meaningless.
  //   2. A GRADIENT ON AN ELEMENT (the Assign / Sale / Retract buttons). Each
  //      colour stop is composited over whatever is behind it, and the pair is
  //      scored against the WORST stop — text has to be legible at both ends.
  //   3. Solid colours, composited upward until opaque.
  const effBg = (el) => {
    let n = el, acc = null
    while (n && n !== document.documentElement) {
      const cs = getComputedStyle(n)
      const isRoot = n === document.body
      if (!isRoot && cs.backgroundImage && /gradient/.test(cs.backgroundImage)) {
        const behind = effBg(n.parentElement || document.body)
        const base = behind.rgb || (behind.stops ? behind.stops[0] : { r: 255, g: 255, b: 255, a: 1 })
        const stops = [...cs.backgroundImage.matchAll(/(?:rgba?|oklab|oklch|lab|lch|color)\((?:[^()]|\([^()]*\))*\)/g)]
          .map((m) => toRgb(m[0])).filter(Boolean)
          .map((c) => (c.a < 1 ? over(c, base) : c))
          .map((c) => (acc ? over(acc, c) : c))
        if (stops.length) return { stops }
      }
      const bg = toRgb(cs.backgroundColor)
      if (bg && bg.a > 0) { acc = acc ? over(acc, bg) : bg; if (acc.a >= 1 || bg.a >= 1) return { rgb: acc } }
      if (isRoot) break
      n = n.parentElement
    }
    const root = toRgb(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 }
    return { rgb: acc ? over(acc, root) : root }
  }

  const fails = [], unknown = [], small = [], ticks = []
  let disabledExempt = 0
  document.querySelectorAll('body *').forEach((el) => {
    const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()
    if (!txt) return
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) return
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    const px = parseFloat(cs.fontSize), w = parseInt(cs.fontWeight) || 400
    // Chart axis ticks (SVG <text>) are held at 12px by agreement; counted
    // separately so they cannot hide a genuine sub-14px label among them.
    const inSvg = !!el.closest('svg')
    if (px < 14) (inSvg ? ticks : small).push({ t: txt.slice(0, 30), px: Math.round(px) })
    // WCAG 1.4.3 exempts INACTIVE controls. A disabled Prev at opacity 0.4 is
    // not a failure; counted in `disabledExempt` so the exemption is visible.
    if (el.closest('button:disabled, [aria-disabled="true"], fieldset:disabled, input:disabled, select:disabled')) { disabledExempt++; return }
    let fg = toRgb(cs.color); if (!fg) return
    // opacity-60 and friends fade the text itself; multiply up the chain.
    let op = 1
    for (let n = el; n && n !== document.body; n = n.parentElement) op *= parseFloat(getComputedStyle(n).opacity) || 1
    if (op < 1) fg = { ...fg, a: fg.a * op }
    const bgr = effBg(el)
    const bgs = bgr.stops || [bgr.rgb]
    let cr = Infinity, bg = bgs[0]
    for (const b of bgs) { const f = fg.a < 1 ? over(fg, b) : fg; const c = ratio(f, b); if (c < cr) { cr = c; bg = b } }
    if (bgr.stops) unknown.push({ t: txt.slice(0, 30), why: 'gradient — scored at worst stop' })
    const need = (px >= 24 || (px >= 18.66 && w >= 700)) ? 3 : 4.5
    if (cr < need) fails.push({ t: txt.slice(0, 34), px: Math.round(px), cr: +cr.toFixed(2), fg: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})` })
  })
  fails.sort((a, b) => a.cr - b.cr)
  const sizes = {}; small.forEach((s) => { sizes[s.px] = (sizes[s.px] || 0) + 1 })
  return { measured: location.pathname, w: innerWidth, fails: fails.length, under14px: small.length, sizes, onGradient: unknown.length, chartTicks: ticks.length, disabledExempt, worst: fails.slice(0, 5), smallest: small.slice(0, 5) }
}
