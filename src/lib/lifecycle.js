import { supabase } from './supabase'
import { getBatchHolders } from './batchHolders'

// ============================================================================
// CENTRAL-STOCK LIFECYCLE (four buckets: At Hand, Dispatched, Sold Out, Expired)
// ----------------------------------------------------------------------------
// Historical bug fix. The old computeLifecycle used
//   sold = qty − quantity_remaining − held
// as a RESIDUAL, which silently swept anything not currently in central
// stock and not currently held into "sold" — including retracted sales.
// It ALSO did not filter archived batches out of the totals.
//
// This module derives every bucket from an authoritative source:
//
//   AT HAND     Σ central_stock_batches.quantity_remaining
//               WHERE expiry_at > now() AND archived_at IS NULL
//
//   EXPIRED     Σ central_stock_batches.quantity_remaining
//               WHERE expiry_at ≤ now() AND archived_at IS NULL
//             + held units whose SOURCE BATCH has itself expired (see below)
//
//   DISPATCHED  Σ per-batch held units where the source batch is still live.
//               "Held" = agents' unsold in-hand FIFO lots (from
//               agent_inventory_ledger via getAgentHoldingsByBatch) PLUS
//               partners' unsold remainders per sales row
//               (units_assigned − units_sold − retracted_units).
//               Both come from getBatchHolders() unchanged.
//
//   SOLD OUT    Σ logistics.sales.units_sold — the REAL customer sales, not a
//               residual. Direct-agent and via-partner both count.
//
// Retracted sales (sales.multigrain_retracted / plain_retracted) are tracked
// as a fifth reconciliation bucket. They are NOT shown as a tile but are
// included in the identity check:
//
//   at_hand + dispatched + sold + expired + retracted
//     ≡ Σ central_stock_batches.quantity (archived_at IS NULL)   per edition
//
// The check runs in DEV only; a mismatch console.warn's without crashing.
//
// NOTE: sales.product_variant stores DISPLAY names ("Multi-Grain High Protein
// Bread" / "Plain High Protein Bread") while every other table uses the
// 'multigrain' / 'plain' token. `normalizeSaleVariant` is the ONE canonical
// mapping — any code that joins across sales and stock MUST route through it.
//
// SIX EDITIONS. central_stock_batches accepts buns and pizza bases as well as
// the two breads. This mattered more than it looks: the old 2-key map plus the
// `if (!perEdition[v]) continue` guard below meant a burger-bun batch was
// silently DROPPED from every bucket — its units vanished from At Hand and
// from the reconciliation identity, with no warning anywhere. Buns and pizza
// bases cannot be assigned or sold onward, so their `running`, `sold` and
// `retracted` are structurally 0 and the identity reduces to
// qty = active + expired.
// ============================================================================

import { STOCK_VARIANT_KEYS } from './stockVariants'

const EDITIONS = STOCK_VARIANT_KEYS

// ONE canonical mapping. sales.product_variant carries full product names, not
// the edition token — feed every sales row through this before summing.
//
// ORDER MATTERS. The old implementation tested `includes('multi')` first,
// which maps "Multigrain Protein Burger Bun" to plain 'multigrain' — a bun
// sale would have been counted as bread. The specific products are therefore
// matched BEFORE the two breads. No such sales row can exist today (the
// assignment tables reject the four new variants, so nothing can be sold
// through), but this function is the one join point between sales and stock,
// and a wrong answer here is invisible: it shows up as bread that sold more
// than was ever produced.
export function normalizeSaleVariant(productVariantText) {
  if (!productVariantText) return null
  const v = String(productVariantText).toLowerCase()
  const multi = v.includes('multi')
  if (v.includes('pizza')) return multi ? 'multigrain-pizza-base' : 'pizza-base'
  if (v.includes('bun')) return multi ? 'multigrain-bun' : 'burger-bun'
  if (multi) return 'multigrain'
  if (v.includes('plain')) return 'plain'
  return null
}

function zeroPerEdition() {
  return Object.fromEntries(
    EDITIONS.map((v) => [
      v,
      { active: 0, running: 0, sold: 0, expired: 0, retracted: 0, qty: 0 },
    ]),
  )
}

// Pure. All inputs already fetched; no I/O. Returns the same shape the summary
// UI consumes (active/running/sold/expired keys retained; retracted + qty are
// new, only used by the assertion / caveat rendering).
export function computeLifecycle({ batches, holdersByBatch, sales, nowMs }) {
  const perEdition = zeroPerEdition()

  // 1) Central + held-by-batch. Archived batches are pre-filtered upstream —
  //    but we double-check here so this function stays safe if called from
  //    elsewhere with unfiltered data.
  for (const b of batches || []) {
    if (b.archived_at) continue
    const v = b.variant
    if (!perEdition[v]) continue

    const rem = Number(b.quantity_remaining || 0)
    const qty = Number(b.quantity || 0)
    const held = (holdersByBatch?.[b.id] || []).reduce(
      (s, h) => s + Number(h.units || 0),
      0,
    )
    const expMs = b.expiry_at ? new Date(b.expiry_at).getTime() : null
    const isExpired = expMs != null && expMs <= nowMs

    perEdition[v].qty += qty
    if (isExpired) {
      // Central-remaining on an expired batch + held units traced to that same
      // expired batch both count as Expired. Held-on-live-batch = Dispatched.
      perEdition[v].expired += rem + held
    } else {
      perEdition[v].active  += rem
      perEdition[v].running += held
    }
  }

  // 2) Real customer sales + retracted. Aggregated per EDITION (not per batch)
  //    — a sold unit stays "sold" regardless of whether its batch later
  //    expires. Same for retracted.
  for (const s of sales || []) {
    const v = normalizeSaleVariant(s.product_variant)
    if (!v || !perEdition[v]) continue
    perEdition[v].sold += Number(s.units_sold || 0)
    // Retraction is tracked in two bread-specific columns; there is no
    // equivalent for the four non-bread variants because they are never
    // assigned onward, so nothing can be retracted from them.
    const retractedForRow =
      v === 'multigrain'
        ? Number(s.multigrain_retracted || 0)
        : v === 'plain'
          ? Number(s.plain_retracted || 0)
          : 0
    perEdition[v].retracted += retractedForRow
  }

  return perEdition
}

// Dev-mode identity assertion. Any drift means either a new outflow path
// escaped this function's model, or a race between the three fetches, or a
// data-integrity issue. Warn only — never crash the panel.
export function assertLifecycleReconciles(perEdition, { silent = false } = {}) {
  const results = {}
  for (const v of EDITIONS) {
    const r = perEdition[v] || {}
    const sum =
      (r.active || 0) +
      (r.running || 0) +
      (r.sold || 0) +
      (r.expired || 0) +
      (r.retracted || 0)
    const ok = sum === (r.qty || 0)
    results[v] = { sum, qty: r.qty || 0, ok }
    if (!ok && !silent && typeof console !== 'undefined') {
      console.warn(
        `[lifecycle] reconciliation failed for ${v}: ` +
          `at_hand(${r.active}) + dispatched(${r.running}) + sold(${r.sold}) + ` +
          `expired(${r.expired}) + retracted(${r.retracted}) = ${sum} ≠ qty(${r.qty})`,
      )
    }
  }
  return results
}

// Data fetch. Batches filtered to non-archived at the source. Sales pulled in
// full so both units_sold and *_retracted are visible. Ledger is fetched by
// getBatchHolders() internally (it walks per-agent FIFO to attribute in-hand
// units to a source batch), so we don't re-fetch it here.
export async function fetchCentralLifecycle() {
  const [batchRes, salesRes, holdersByBatch] = await Promise.all([
    supabase
      .from('central_stock_batches_v')
      .select('id, variant, quantity, quantity_remaining, expiry_at, archived_at')
      .is('archived_at', null),
    supabase
      .from('sales')
      .select('product_variant, units_sold, multigrain_retracted, plain_retracted'),
    getBatchHolders(),
  ])
  if (batchRes.error) throw batchRes.error
  if (salesRes.error) throw salesRes.error
  return {
    batches: batchRes.data || [],
    sales: salesRes.data || [],
    holdersByBatch: holdersByBatch || {},
  }
}
