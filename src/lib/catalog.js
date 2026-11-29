import { supabase } from './supabase'

// ============================================================================
// PRODUCT CATALOGUE — read from public.products AT RUNTIME.
// ----------------------------------------------------------------------------
// Six products, and their prices are NOT hardcoded here on purpose. A price
// baked into the dashboard bundle is how a stale MRP ends up on a receipt: the
// website changes a price through the admin panel, this app keeps charging
// last month's number, and nobody notices until a customer does.
//
// Reachability (verified on prod 2026-11-29): public.products carries a
// permissive SELECT policy "products are publicly readable" for
// {anon, authenticated} with qual `is_active = true`. So the dashboard's anon
// key can read it, and only active products are visible — an archived product
// simply stops being offered, which is the behaviour we want.
//
// The shared client pins db.schema = 'logistics', so `.from('products')` would
// look for logistics.products, which does not exist. `.schema('public')` is
// how we cross over without standing up a second client (supabase-js >= 2.9).
//
// NOTE ON PRICE AUTHORITY — read before wiring this into a sell form.
// There are two price sources in this system and they do not agree:
//   * public.products.price_inr          — the website's MRP, all six products
//   * logistics.price_settings.unit_price — admin-editable, TWO rows only
//     ('multigrain', 'plain'), and it is what record_partner_sale /
//     record_agent_sale_for_partner actually charge via get_unit_price()
//     when p_unit_price is NULL.
// On 2026-11-29 products.multigrain = 160 while price_settings' documented
// fallback for multigrain = 159. Whichever number a screen DISPLAYS must be
// the number it passes to the RPC as p_unit_price, or the receipt disagrees
// with the shelf. See src/lib/priceSettings.js for the existing convention.
// ============================================================================

export const PRODUCT_COLUMNS = 'id, name, price_inr, weight, sort_order, is_active'

/**
 * Active products, cheapest-to-wire shape for a line-item form.
 * `pricePaise` is derived once here so no caller re-does the ×100.
 */
export async function getCatalog() {
  const { data, error } = await supabase
    .schema('public')
    .from('products')
    .select(PRODUCT_COLUMNS)
    .eq('is_active', true)
    // sort_order is NOT unique — on 2026-11-29 both 'high-protein' and
    // 'multigrain' carry sort_order = 2. Without the id tiebreak the two
    // breads swap places between renders for no reason.
    .order('sort_order', { ascending: true, nullsFirst: false })
    .order('id', { ascending: true })

  if (error) throw error

  return (data || []).map((p) => ({
    slug: p.id,
    name: p.name,
    weight: p.weight,
    priceInr: Number(p.price_inr),
    pricePaise: Math.round(Number(p.price_inr) * 100),
    sortOrder: p.sort_order,
  }))
}

/** Blank order lines, one per product, MRP prefilled, qty 0. */
export function emptyOrderLines(catalog) {
  return (catalog || []).map((p) => ({
    slug: p.slug,
    name: p.name,
    weight: p.weight,
    qty: 0,
    unitPricePaise: p.pricePaise,
  }))
}

/** Only the lines actually being sold, in sale_items insert shape. */
export function orderLinesToSaleItems(saleId, lines) {
  return (lines || [])
    .filter((l) => Number(l.qty) > 0)
    .map((l) => ({
      sale_id: saleId,
      product_slug: l.slug,
      product_name: l.name,
      qty: Number(l.qty),
      // Paise, and > 0 — both are CHECK constraints on logistics.sale_items,
      // so a zero-priced line is rejected by the database, not stored.
      unit_price_paise: Number(l.unitPricePaise),
    }))
}

/** Order total in paise. */
export function orderTotalPaise(lines) {
  return (lines || []).reduce(
    (sum, l) => sum + (Number(l.qty) || 0) * (Number(l.unitPricePaise) || 0),
    0,
  )
}
