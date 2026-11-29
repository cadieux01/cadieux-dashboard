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
const coverage = { sameLine: 0, ancestor: 0, assumedSurface: 0 }
let examined = 0

// Background forms this script can resolve to a literal colour. Anything a
// line uses that is NOT one of these is UNMEASURABLE and fails the run — it
// is not skipped, because a silent skip is how the fall-through families
// survived four sweeps.
const BG_ANY = new RegExp(`(?<![\\w:-])bg-(?:(${fam})-(\\d+)(?:\\/(\\d+))?|(white|black)|\\[(#[0-9a-fA-F]{3,8})\\])(?![\\w-])`)
const BG_UNKNOWN = /(?<![\w:-])bg-(?!\[)(?!transparent\b)(?!current\b)(?!inherit\b)([a-z][\w.-]*)/
const TX_ANY = new RegExp(`(?<![\\w:-])text-(${fam})-(\\d+)(?![\\w\\/-])`, 'g')
const LITERAL = { white: '#ffffff', black: '#000000' }

function bgFromMatch(m, parent) {
  if (m[1]) {
    const tok = `${m[1]}-${m[2]}`
    if (!vars[tok]) return { err: `bg-${tok} is not declared in @theme` }
    const base = toRgb(vars[tok])
    return { rgb: m[3] ? composite(base, Number(m[3]) / 100, parent) : base }
  }
  if (m[4]) return { rgb: toRgb(LITERAL[m[4]]) }
  if (m[5]) return { rgb: toRgb(m[5]) }
  return { err: 'unrecognised background form' }
}

for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const stack = []                      // [indent, rgb] ancestor backgrounds
  let inBlockComment = false
  lines.forEach((raw, i) => {
    const trimmed = raw.trim()
    if (inBlockComment) { if (trimmed.includes('*/')) inBlockComment = false; return }
    if (trimmed.startsWith('/*') || trimmed.startsWith('{/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true
      return
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
    const line = raw.replace(/\s\/\/[^\n]*$/, '')
    const indent = raw.length - raw.trimStart().length
    while (stack.length && indent <= stack[stack.length - 1][0]) stack.pop()
    const parent = stack.length ? stack[stack.length - 1][1] : toRgb(SURFACE)
    const at = `${file}:${i + 1}`

    // Pair a text token with a background ONLY when both sit in the same
    // quoted class string. A config object like
    //   expired: { dotCls: 'bg-rose-400', countCls: 'text-rose-300' }
    // puts two DIFFERENT elements' classes on one line, and pairing across
    // them invents a failure that does not exist on screen.
    const groups = []
    for (const q of line.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g)) {
      const str = q[1] ?? q[2] ?? q[3] ?? ''
      if (str.includes('-')) for (const part of str.split(/\?\s*/)) groups.push(part)
    }
    if (!groups.length) groups.push(line)
    for (const group of groups) {
    const bgm = group.match(BG_ANY)
    let own = null
    if (bgm) {
      const r = bgFromMatch(bgm, parent)
      if (r.err) { unmeasurable.push({ at, tok: bgm[0], why: r.err }); continue }
      own = r.rgb
      if (/<[a-zA-Z]|className/.test(line)) stack.push([indent, own])
    } else {
      const unk = group.match(BG_UNKNOWN)
      if (unk && TX_ANY.test(group)) {
        TX_ANY.lastIndex = 0
        unmeasurable.push({ at, tok: unk[0], why: 'background form this script cannot resolve to a colour' })
        continue
      }
      TX_ANY.lastIndex = 0
    }

    const bgRgb = own || parent
    for (const tm of group.matchAll(TX_ANY)) {
      const txTok = `${tm[1]}-${tm[2]}`
      if (!vars[txTok]) {
        unmeasurable.push({ at, tok: `text-${txTok}`, why: 'not declared in @theme — resolves to a Tailwind default that can move on upgrade' })
        continue
      }
      examined++
      if (own) coverage.sameLine++
      else if (stack.length) coverage.ancestor++
      else coverage.assumedSurface++
      let fgRgb
      try { fgRgb = toRgb(vars[txTok]) } catch (err) {
        unmeasurable.push({ at, tok: txTok, why: err.message }); continue
      }
      // An <svg> or an icon component is a non-text graphic: WCAG 1.4.11 asks
      // for 3:1, not 4.5:1. Measuring icons as body text invents failures.
      const isIcon = /<svg|size=\{/.test(line)
      const need = isIcon ? 3 : AA
      const ratio = contrast(fgRgb, bgRgb)
      if (ratio < need) {
        fails.push({ at, txTok, bgTok: bgm ? bgm[0] : (stack.length ? 'inherited' : 'surface'),
                     alpha: bgm && bgm[3] ? bgm[3] : '', ratio, fg: toHex(fgRgb), bg: toHex(bgRgb) })
      }
    }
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
