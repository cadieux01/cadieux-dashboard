#!/usr/bin/env node
// ============================================================================
// CONTRAST GUARD — every same-line (text, tinted-background) pair in src/.
// Run: npm run contrast      Exit 1 if anything fails OR cannot be measured.
// ----------------------------------------------------------------------------
// WHY THIS EXISTS IN THE REPO AND NOT IN SOMEBODY'S /tmp
//
// The first version of this scan lived in a scratch directory and had two
// faults that both made its "0 failing" worth nothing:
//
//   1. It wrapped each measurement in `try { ... } catch { return }`. Any pair
//      whose token it could not parse was DROPPED FROM THE COUNT with no
//      message. Tailwind v4 declares its defaults in oklch() and the parser
//      only read hex, so every pair touching an undeclared token was invisible
//      — 5 of them, at the time, in RegisterOrder and WebsiteCustomers.
//   2. Its family list was hardcoded to emerald/amber/rose/violet/indigo. The
//      app also uses sky, blue, purple, cyan and orange, and those were never
//      examined at all.
//
// Both are fixed here: families are discovered from the source, and an
// unmeasurable pair is a FAILURE that names itself and sets exit 1. A zero from
// this script means "nothing failed and nothing was skipped".
//
// WHAT IT STILL CANNOT SEE, stated so the zero is not over-read: it matches a
// text class and a background class on the SAME source line. A className split
// across lines, or assembled from a variable or lookup table, is invisible to
// it. It also assumes the composite sits on the white card surface (#FFFFFF),
// which is true for .dashboard-panel but not for text on a solid dark fill.
// ============================================================================

import fs from 'fs'
import path from 'path'
import { parseTheme, toRgb, contrast, composite, toHex } from './contrast-lib.mjs'

const AA = 4.5
const SURFACE = '#FFFFFF'
const ROOT = 'src'

const vars = parseTheme(fs.readFileSync(path.join(ROOT, 'index.css'), 'utf8'))

const files = []
;(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.jsx?$/.test(e.name)) files.push(p)
  }
})(ROOT)

// Families are DISCOVERED, not listed, so a newly introduced colour cannot
// slip past by not being on a hardcoded list.
const FAMILY = /[a-z]+/
const families = new Set()
for (const f of files) {
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/\b(?:text|bg)-([a-z]+)-\d+\b/g)) {
    families.add(m[1])
  }
}
const fam = [...families].sort().join('|')
const BG = new RegExp(`\\bbg-(${fam})-(\\d+)\\/(\\d+)\\b`)
const TX = new RegExp(`\\btext-(${fam})-(\\d+)\\b`)

const fails = []
const unmeasurable = []
let examined = 0

for (const file of files) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const bg = line.match(BG)
    if (!bg) return
    const tx = line.match(TX)
    if (!tx) return
    const at = `${file}:${i + 1}`
    const bgTok = `${bg[1]}-${bg[2]}`
    const txTok = `${tx[1]}-${tx[2]}`
    const alpha = Number(bg[3]) / 100
    examined++

    // NO silent catch. A token we cannot resolve is reported, by name, and
    // fails the run — that is the whole point of this rewrite.
    for (const tok of [bgTok, txTok]) {
      if (!vars[tok]) {
        unmeasurable.push({ at, tok, why: 'not declared in @theme — resolves to a Tailwind default that can move on upgrade' })
        return
      }
    }
    let fgRgb, bgRgb
    try {
      bgRgb = composite(toRgb(vars[bgTok]), alpha, toRgb(SURFACE))
      fgRgb = toRgb(vars[txTok])
    } catch (err) {
      unmeasurable.push({ at, tok: `${txTok} / ${bgTok}`, why: err.message })
      return
    }
    const ratio = contrast(fgRgb, bgRgb)
    if (ratio < AA) {
      fails.push({ at, txTok, bgTok, alpha: bg[3], ratio, fg: toHex(fgRgb), bg: toHex(bgRgb) })
    }
  })
}

console.log(`families discovered : ${[...families].sort().join(', ')}`)
console.log(`pairs examined      : ${examined}`)
console.log(`failing AA (<${AA}:1) : ${fails.length}`)
console.log(`UNMEASURABLE        : ${unmeasurable.length}`)

if (fails.length) {
  console.log('\nFAILING:')
  for (const f of fails.sort((a, b) => a.ratio - b.ratio)) {
    console.log(`  ${f.ratio.toFixed(2)}:1  text-${f.txTok} on bg-${f.bgTok}/${f.alpha}  (${f.fg} on ${f.bg})  ${f.at}`)
  }
}
if (unmeasurable.length) {
  console.log('\nUNMEASURABLE — these are failures, not exclusions:')
  for (const u of unmeasurable) {
    console.log(`  ${u.tok.padEnd(16)} ${u.at}\n      ${u.why}`)
  }
}

const bad = fails.length + unmeasurable.length
if (bad === 0) console.log('\nOK — nothing failed and nothing was skipped.')
process.exit(bad === 0 ? 0 : 1)
