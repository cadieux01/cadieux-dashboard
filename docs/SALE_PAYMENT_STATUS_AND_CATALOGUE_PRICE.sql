-- ============================================================================
-- record_sale_with_items: atomic Credit/Prepaid, and the catalogue as the
-- single source of price.
-- ----------------------------------------------------------------------------
-- *** NOT APPLIED. Written only. Apply BY HAND via MCP apply_migration       ***
-- *** against prod ref uejagupcwevadfhfuadv, then rename this file to the     ***
-- *** minted ledger version. There is no DB password anywhere, so psql        ***
-- *** cannot connect and there is no exit code to quote.                      ***
--
-- WHAT THIS CHANGES, AND WHY
--
-- 1. PAYMENT MODE IN THE SAME WRITE.
--    record_sale_with_items never referenced payment_status, so a six-product
--    order could not record Credit vs Prepaid at all. The alternative — call
--    the RPC and then UPDATE sales SET payment_status — is not atomic: a
--    failure between the two leaves a real order carrying the wrong payment
--    state, on every sale. So the column is set in the SAME insert that
--    creates the header. There is no second statement to fail.
--
--    The vocabulary is already fixed by the existing CHECK on sales:
--    NULL | 'pending' | 'awaiting_verification' | 'paid', and assign_sale_fifo
--    already speaks it ("payment_status must be credit (pending) or paid").
--    This function accepts the same two words, so Assign and Sale cannot drift:
--        Credit  -> 'pending'
--        Prepaid -> 'paid'
--
-- 2. PRICE COMES FROM public.products.price_inr, SERVER SIDE.
--    Before: unit_price_paise was whatever the client sent, validated only as
--    "> 0". A stale tab, or a hand-made request, could charge any number and
--    the server would store it. "The displayed price is the charged price" was
--    a promise the client kept, not one the server enforced.
--
--    Now the price is READ from the catalogue inside the function. The client
--    may still send unit_price_paise, but only as a STALENESS CHECK: if it
--    disagrees with the catalogue the call is rejected naming both numbers,
--    rather than silently charging a different figure than the operator saw.
--    Send it as null to accept the catalogue price.
--
--    public.products.price_inr is in whole rupees; sale_items.unit_price_paise
--    is paise. The x100 happens once, here.
--
-- WHAT THIS DELIBERATELY DOES NOT CHANGE
--
--    * The four products with no stock model (burger-bun, pizza-base,
--      multigrain-bun, multigrain-pizza-base) are still recorded as line items
--      with no stock accounting. Making Sale refuse them — "no selling
--      unassigned stock" — is NOT done here, because a partner cannot hold
--      them in the first place: partner_assignments, agent_inventory_ledger,
--      allotments, partner_requests and unsold_units all CHECK the variant
--      against ARRAY['multigrain','plain'] only. Widening that is a change to
--      the core ledger, not to this function. See the report.
--    * assign_sale_fifo's c_mg_price 149 / c_pl_price 109 constants, which
--      feed amount_owed. They disagree with the catalogue (160 / 120) and so
--      understate what a partner owes. Correcting them changes money already
--      owed, so it is Raja's call and is not smuggled in here.
--    * logistics.price_settings. It currently MATCHES the catalogue on all six
--      variants, so nothing is out of step today; this function simply stops
--      depending on it.
--
-- IDEMPOTENT: CREATE OR REPLACE only. No DDL on tables, no grants changed, no
-- data written. Re-running replaces the function with the same body.
-- ============================================================================

create or replace function logistics.record_sale_with_items(
  p_partner        uuid,
  p_buyer_name     text  default null,
  p_buyer_contact  text  default null,
  p_items          jsonb default '[]'::jsonb,
  p_customer_notes text  default null,
  p_agent_override uuid  default null,
  p_payment_status text  default 'pending'
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_role     text := logistics.app_role();
  v_caller   uuid := auth.uid();
  v_header   uuid;
  v_count    integer;
  v_bad      text;
  v_variant  text;
  v_pay      text := lower(coalesce(p_payment_status, 'pending'));
  v_gross    numeric := 0;
  r          record;
begin
  if v_role is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  -- Same authorisation rule as record_partner_sale: staff, or the partner
  -- acting for themselves.
  -- NULL-SAFE ON PURPOSE. `v_caller = p_partner` is NULL when auth.uid() has
  -- no JWT subject, and `false or NULL` is NULL, and `if NULL then` does not
  -- fire - so the naive form lets an unidentified caller through.
  if not (v_role in ('admin', 'sales')
          or (v_caller is not null and v_caller = p_partner)) then
    raise exception 'Not authorized to record a sale for this partner'
      using errcode = '42501';
  end if;
  if p_partner is null then
    raise exception 'partner is required' using errcode = 'check_violation';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'p_items must be a non-empty JSON array of lines'
      using errcode = 'check_violation';
  end if;

  -- Credit or Prepaid, in the same vocabulary assign_sale_fifo uses.
  if v_pay = 'credit' then
    v_pay := 'pending';
  end if;
  if v_pay not in ('pending', 'paid') then
    raise exception 'payment_status must be credit (pending) or paid'
      using errcode = 'check_violation';
  end if;

  -- Validate every line BEFORE writing anything, naming the bad line.
  -- unit_price_paise is now OPTIONAL: null means "use the catalogue". When it
  -- is supplied it must MATCH the catalogue, so a stale screen is refused
  -- rather than quietly charging yesterday's price.
  select string_agg(format('line %s: %s', idx, why), '; ')
    into v_bad
    from (
      select ord as idx,
             case
               when nullif(btrim(coalesce(e ->> 'slug', '')), '') is null
                 then 'missing slug'
               when coalesce((e ->> 'qty')::numeric, 0) <= 0
                 then 'qty must be > 0'
               when coalesce((e ->> 'qty')::numeric, 0)
                    <> trunc(coalesce((e ->> 'qty')::numeric, 0))
                 then 'qty must be a whole number'
               when not exists (
                      select 1 from public.products p
                       where p.id = e ->> 'slug' and p.is_active
                    )
                 then format('unknown or inactive product %L', e ->> 'slug')
               when (select p.price_inr from public.products p
                      where p.id = e ->> 'slug') is null
                 then format('product %L has no catalogue price', e ->> 'slug')
               when (select p.price_inr from public.products p
                      where p.id = e ->> 'slug') <= 0
                 then format('product %L has a non-positive catalogue price', e ->> 'slug')
               when (e ->> 'unit_price_paise') is not null
                and (e ->> 'unit_price_paise')::numeric
                    <> (select p.price_inr * 100 from public.products p
                         where p.id = e ->> 'slug')
                 then format(
                        'price is stale for %L: screen said %s paise, catalogue says %s paise. Refresh and re-enter.',
                        e ->> 'slug',
                        (e ->> 'unit_price_paise'),
                        (select p.price_inr * 100 from public.products p
                          where p.id = e ->> 'slug'))
               else null
             end as why
        from jsonb_array_elements(p_items) with ordinality as t(e, ord)
    ) x
   where why is not null;

  if v_bad is not null then
    raise exception 'invalid order lines: %', v_bad using errcode = 'check_violation';
  end if;

  -- Reject the same product twice in one order rather than storing two lines
  -- that every total then has to remember to add up.
  select count(*) into v_count
    from (
      select e ->> 'slug' as slug
        from jsonb_array_elements(p_items) e
       group by 1 having count(*) > 1
    ) d;
  if v_count > 0 then
    raise exception 'the same product appears more than once in p_items'
      using errcode = 'check_violation';
  end if;

  -- Order value, from the catalogue and nothing else.
  select coalesce(sum((e ->> 'qty')::integer * p.price_inr), 0)
    into v_gross
    from jsonb_array_elements(p_items) e
    join public.products p on p.id = e ->> 'slug';

  -- 1. the order header: zero units, by design. payment_status and
  --    amount_gross are set HERE, in this one insert - never by a follow-up
  --    UPDATE. paid_at mirrors assign_sale_fifo: stamped only when prepaid.
  insert into logistics.sales (
    trainer_id, agent_id,
    units_assigned, units_sold, retracted_units,
    multigrain_assigned, plain_assigned,
    date_of_assignment, purchase_date,
    buyer_name, buyer_contact, customer_notes,
    payment_status, amount_gross, paid_at
  ) values (
    p_partner, p_agent_override,
    0, 0, 0,
    0, 0,
    current_date, current_date,
    p_buyer_name, p_buyer_contact, p_customer_notes,
    v_pay, v_gross,
    case when v_pay = 'paid' then now() else null end
  ) returning id into v_header;

  -- 2. the lines. product_name AND unit_price_paise are both snapshotted from
  --    the catalogue as it is NOW, so a later rename or reprice does not
  --    rewrite history.
  insert into logistics.sale_items
    (sale_id, product_slug, product_name, qty, unit_price_paise)
  select v_header,
         e ->> 'slug',
         coalesce(p.name, e ->> 'slug'),
         (e ->> 'qty')::integer,
         (p.price_inr * 100)::integer
    from jsonb_array_elements(p_items) e
    join public.products p on p.id = e ->> 'slug';

  -- 3. stock drawdown, only for the two variants that HAVE stock. This is what
  --    enforces "sell only what the partner holds": record_partner_sale raises
  --    partner_insufficient_stock when the FIFO walk cannot cover the units.
  for r in
    select e ->> 'slug'           as slug,
           (e ->> 'qty')::integer as qty,
           p.price_inr            as rupees
      from jsonb_array_elements(p_items) e
      join public.products p on p.id = e ->> 'slug'
  loop
    v_variant := case r.slug
                   when 'multigrain'   then 'multigrain'
                   when 'high-protein' then 'plain'
                   else null
                 end;
    if v_variant is not null then
      perform logistics.record_partner_sale(
        p_partner        => p_partner,
        p_variant        => v_variant,
        p_units          => r.qty,
        p_unit_price     => r.rupees,
        p_buyer_name     => null,
        p_buyer_contact  => null,
        p_picture_url    => null,
        p_qr_code_url    => null,
        p_customer_notes => null,
        p_agent_override => p_agent_override
      );
    end if;
  end loop;

  return v_header;
end
$function$;

-- The 6-arg signature is replaced by this 7-arg one only because the new
-- parameter has a DEFAULT, so existing 6-arg callers keep working and get
-- 'pending'. If the old signature survives as a separate overload the call
-- becomes ambiguous, so drop it explicitly if it is still there.
drop function if exists logistics.record_sale_with_items(uuid, text, text, jsonb, text, uuid);

revoke all on function logistics.record_sale_with_items(uuid, text, text, jsonb, text, uuid, text) from public, anon;
grant execute on function logistics.record_sale_with_items(uuid, text, text, jsonb, text, uuid, text) to authenticated;
