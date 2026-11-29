-- ============================================================================
-- SALE_ITEMS_AND_ADMIN_CUSTOMERS
-- ----------------------------------------------------------------------------
-- *** NOT APPLIED. Written only. Apply BY HAND in the Supabase SQL Editor   ***
-- *** against prod ref uejagupcwevadfhfuadv, the way every other .sql in    ***
-- *** this repo root is applied. `supabase db push` is never run here.      ***
--
-- Two unrelated-looking halves that share one cause: the dashboard cannot
-- describe what was actually sold, and cannot see who bought it.
--
--   PART 1  logistics.sale_items — per-product sale lines, so an order can
--           name any of the six products instead of the two hardcoded
--           columns (multigrain_assigned / plain_assigned) that are the
--           reason only two products appear anywhere today.
--   PART 2  logistics.admin_customers / admin_customer_totals — admin-only
--           readers for public.customers + public.orders.
--
-- Measured against prod on 2026-11-29 before writing (re-check before trusting
-- any number here): logistics.sales = 12 rows, public.customers = 1415,
-- public.orders = 1276. Counting only NON-CANCELLED orders (which is how this
-- migration counts everywhere): 849 customers have ordered and 186 have
-- ordered 2+ times. Including cancellations those are 900 and 234 — the looser
-- pair, deliberately not used.
-- orders.cancelled_at IS NULL on all 1276 rows, orders.status is one of
-- {pending, confirmed, delivered, cancelled}.
-- ============================================================================

begin;


-- ============================================================================
-- PART 1 — logistics.sale_items
-- ============================================================================

create table if not exists logistics.sale_items (
  id               uuid        primary key default gen_random_uuid(),
  sale_id          uuid        not null
                               references logistics.sales(id) on delete cascade,
  -- Deliberately NOT a foreign key to public.products(id). These rows are a
  -- historical record of what was sold at a price; they must survive a product
  -- being renamed, archived or deleted from the catalogue. A cross-schema FK
  -- would also couple logistics to public for no gain here.
  product_slug     text        not null,
  -- The product's display name AS SOLD. Snapshotted, not joined, for the same
  -- reason: a receipt reprinted next year must say what the customer bought.
  product_name     text        not null,
  qty              integer     not null check (qty > 0),
  -- Paise, never rupees, and never numeric. logistics.sales.unit_price is
  -- numeric rupees; that mixed-unit money is what this column exists to stop
  -- spreading.
  unit_price_paise integer     not null check (unit_price_paise > 0),
  created_at       timestamptz not null default now()
);

comment on table logistics.sale_items is
  'Per-product lines for a logistics.sales row. Added 2026-11-29 so a sale can '
  'name any of the six products; sales.multigrain_assigned / plain_assigned '
  'remain in place and are NOT dropped by this migration.';

create index if not exists sale_items_sale_id_idx
  on logistics.sale_items (sale_id);
create index if not exists sale_items_product_slug_idx
  on logistics.sale_items (product_slug);


-- ---------------------------------------------------------------- RLS + grants
-- Mirrors logistics.sales exactly: same policy-name shape ("lgx: ..."), same
-- roles ({public}, not {authenticated} — the predicates do the work), same
-- helpers, same authenticated=arwd ACL. Partners reach their own lines through
-- the parent sale's trainer_id, since sale_items has no trainer of its own.
alter table logistics.sale_items enable row level security;

grant select, insert, update, delete on logistics.sale_items to authenticated;

drop policy if exists "lgx: admin and sales read sale_items" on logistics.sale_items;
create policy "lgx: admin and sales read sale_items"
  on logistics.sale_items for select
  using (logistics.is_admin_or_sales());

drop policy if exists "lgx: partners read own sale_items" on logistics.sale_items;
create policy "lgx: partners read own sale_items"
  on logistics.sale_items for select
  using (
    logistics.is_partner()
    and exists (
      select 1 from logistics.sales s
       where s.id = sale_items.sale_id and s.trainer_id = auth.uid()
    )
  );

drop policy if exists "lgx: admin and sales insert sale_items" on logistics.sale_items;
create policy "lgx: admin and sales insert sale_items"
  on logistics.sale_items for insert
  with check (logistics.is_admin_or_sales());

drop policy if exists "lgx: partners insert own sale_items" on logistics.sale_items;
create policy "lgx: partners insert own sale_items"
  on logistics.sale_items for insert
  with check (
    logistics.is_partner()
    and exists (
      select 1 from logistics.sales s
       where s.id = sale_items.sale_id and s.trainer_id = auth.uid()
    )
  );

drop policy if exists "lgx: admin and sales update sale_items" on logistics.sale_items;
create policy "lgx: admin and sales update sale_items"
  on logistics.sale_items for update
  using (logistics.is_admin_or_sales())
  with check (logistics.is_admin_or_sales());

drop policy if exists "lgx: admin and sales delete sale_items" on logistics.sale_items;
create policy "lgx: admin and sales delete sale_items"
  on logistics.sale_items for delete
  using (logistics.is_admin_or_sales());

drop policy if exists "lgx: partners delete own sale_items" on logistics.sale_items;
create policy "lgx: partners delete own sale_items"
  on logistics.sale_items for delete
  using (
    logistics.is_partner()
    and exists (
      select 1 from logistics.sales s
       where s.id = sale_items.sale_id and s.trainer_id = auth.uid()
    )
  );


-- -------------------------------------------------------------------- BACKFILL
-- Shape of the 12 existing rows, READ from prod on 2026-11-29 rather than
-- assumed (the brief's wording allowed for a two-product row; the data has
-- none):
--   * every row is SINGLE-product — multigrain_assigned > 0 XOR
--     plain_assigned > 0. No row has both, so each sale yields exactly ONE line.
--   * product_variant and product_edition are identical on all 12 and hold a
--     DISPLAY name: 'Multi-Grain High Protein Bread' or 'Plain High Protein
--     Bread'. Neither is a slug.
--   * unit_price is numeric RUPEES: 149, 109 or 120. Never 0, so the
--     unit_price_paise > 0 check cannot bite.
--   * amount_gross is NULL on all 12 — there is no stored money total to use.
--   * units_assigned always equals multigrain_assigned + plain_assigned.
--
-- Slug mapping. 'Plain High Protein Bread' maps to 'high-protein', NOT to a
-- 'plain' slug — that product's slug has always been high-protein and the
-- website's reviews/PDP routes depend on it. 'Multi-Grain ...' maps to
-- 'multigrain'.
--
-- qty comes from *_assigned, per the brief. One row disagrees with its own
-- sold figure and is called out after the insert; see the assertion block.
--
-- product_name keeps the HISTORICAL product_variant text, not today's
-- catalogue name, so a reprint matches the original receipt.
insert into logistics.sale_items
  (sale_id, product_slug, product_name, qty, unit_price_paise, created_at)
select s.id,
       'multigrain',
       coalesce(nullif(btrim(s.product_variant), ''), 'Multi-Grain High Protein Bread'),
       s.multigrain_assigned,
       round(s.unit_price * 100)::integer,
       s.created_at
  from logistics.sales s
 where s.multigrain_assigned > 0
   and s.unit_price > 0
union all
select s.id,
       'high-protein',
       coalesce(nullif(btrim(s.product_variant), ''), 'Plain High Protein Bread'),
       s.plain_assigned,
       round(s.unit_price * 100)::integer,
       s.created_at
  from logistics.sales s
 where s.plain_assigned > 0
   and s.unit_price > 0;

-- Fail LOUDLY rather than leave a half-backfilled ledger. A row with
-- unit_price = 0 or a NULL assigned pair would be silently skipped by the
-- WHERE clauses above, and a silently short backfill is the whole bug class
-- this table is meant to end.
do $$
declare
  v_sales      integer;
  v_expected   integer;
  v_got        integer;
  v_skipped    integer;
  v_mismatched text;
begin
  select count(*) into v_sales from logistics.sales;

  select count(*) into v_expected
    from logistics.sales s
   where (s.multigrain_assigned > 0 or s.plain_assigned > 0)
     and s.unit_price > 0;

  select count(*) into v_got from logistics.sale_items;

  select count(*) into v_skipped
    from logistics.sales s
   where (s.multigrain_assigned > 0 or s.plain_assigned > 0)
     and (s.unit_price is null or s.unit_price <= 0);

  if v_skipped > 0 then
    raise exception
      'backfill incomplete: % sales row(s) have units assigned but unit_price <= 0, '
      'so they produced no line and would be invisible in sale_items', v_skipped
      using errcode = 'data_exception';
  end if;

  if v_got < v_expected then
    raise exception 'backfill short: expected at least % line(s), got %',
      v_expected, v_got using errcode = 'data_exception';
  end if;

  raise notice 'sale_items backfill: % sales row(s) -> % line(s)', v_sales, v_got;

  -- Informational, NOT a failure: rows where assigned <> sold, i.e. part of
  -- the sale was retracted. qty follows *_assigned as instructed, so these
  -- lines intentionally record what was handed over, not what stuck.
  select string_agg(s.id::text || ' (assigned=' || s.units_assigned
                    || ', sold=' || s.units_sold
                    || ', retracted=' || s.retracted_units || ')', '; ')
    into v_mismatched
    from logistics.sales s
   where s.units_assigned is distinct from s.units_sold;

  if v_mismatched is not null then
    raise notice 'NOTE qty=assigned, and these sale(s) were partly retracted: %',
      v_mismatched;
  end if;
end $$;


-- ============================================================================
-- PART 2 — admin-only readers for public.customers / public.orders
-- ============================================================================
-- Why SECURITY DEFINER and not a policy change:
--   public.customers and public.orders each carry a RESTRICTIVE policy
--   ("deny all anon", using(false)) over {anon, authenticated}. RESTRICTIVE
--   policies AND together with everything else, so no permissive policy added
--   here could ever grant read access — and those two policies are precisely
--   what keeps the customer list away from the anon key. They are NOT touched.
--
-- The load-bearing detail, measured 2026-11-29: both tables are owned by
-- `postgres` AND have relforcerowsecurity = true. FORCE ROW LEVEL SECURITY
-- normally subjects even the owner to RLS — but `postgres` has
-- rolbypassrls = true, and BYPASSRLS wins over FORCE. So these functions see
-- the rows only while they are owned by a BYPASSRLS role.
--
-- If they are ever recreated by a role WITHOUT bypassrls, the restrictive deny
-- applies to the definer and the functions return ZERO ROWS — no error, just
-- an empty customer list that looks like "no customers yet". The assertion at
-- the end of this file exists to turn that silent failure into a loud one.

create or replace function logistics.admin_customers(
  p_search     text    default null,
  p_limit      integer default 50,
  p_offset     integer default 0,
  -- Appended with defaults, so the three-argument call in the brief still
  -- works positionally. Server-side sorting is not optional: sorting one
  -- 50-row page in the browser does not sort 1415 customers.
  p_sort       text    default 'revenue',   -- revenue|orders|items|last_order|name
  p_desc       boolean default true,
  p_min_orders integer default 0            -- pass 2 for repeat customers only
)
returns table (
  customer_id           uuid,
  full_name             text,
  phone                 text,
  total_orders          bigint,
  cancelled_orders      bigint,
  total_items           bigint,
  total_revenue_paise   bigint,
  first_order_at        timestamptz,
  last_order_at         timestamptz,
  days_since_last_order integer,
  total_count           bigint
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_sort   text    := lower(coalesce(p_sort, 'revenue'));
  v_search text    := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not logistics.is_admin() then
    raise exception 'admin only: the website customer list is not readable by this role'
      using errcode = 'insufficient_privilege';
  end if;

  if v_sort not in ('revenue', 'orders', 'items', 'last_order', 'name') then
    raise exception 'unknown sort %, expected revenue|orders|items|last_order|name', p_sort
      using errcode = 'invalid_parameter_value';
  end if;

  return query
  with agg as (
    select c.id   as cid,
           c.full_name as cname,
           c.phone     as cphone,
           -- EVERY aggregate here excludes status = 'cancelled': the order
           -- count, the items, the revenue and both dates. They have to agree.
           -- A customer whose second order was cancelled is not a repeat
           -- customer, and "last order" must not point at an order that
           -- contributed no revenue. This moves the repeat population from
           -- 234 to 186 — the correct, tighter number. n_cancelled is kept
           -- beside it, purely informational, so nothing is hidden.
           count(o.id) filter (where o.status <> 'cancelled')      as n_orders,
           count(o.id) filter (where o.status = 'cancelled')       as n_cancelled,
           coalesce(sum(
             case when o.status <> 'cancelled' then (
               select coalesce(sum(
                        coalesce(
                          nullif(e ->> 'qty', '')::numeric,
                          nullif(e ->> 'quantity', '')::numeric,
                          0
                        )), 0)
                 from jsonb_array_elements(
                        case when jsonb_typeof(o.items) = 'array'
                             then o.items else '[]'::jsonb end) e
             ) else 0 end
           ), 0)::bigint                                           as n_items,
           -- orders.total_amount is numeric RUPEES. Paise is the unit that
           -- leaves this function.
           coalesce(sum(
             case when o.status <> 'cancelled'
                  then round(coalesce(o.total_amount, 0) * 100)
                  else 0 end
           ), 0)::bigint                                           as revenue_paise,
           min(o.created_at) filter (where o.status <> 'cancelled') as first_at,
           max(o.created_at) filter (where o.status <> 'cancelled') as last_at
      from public.customers c
      left join public.orders o on o.customer_id = c.id
     where v_search is null
        or c.full_name ilike '%' || v_search || '%'
        or c.phone     ilike '%' || v_search || '%'
     group by c.id, c.full_name, c.phone
  ),
  filtered as (
    select * from agg where n_orders >= greatest(coalesce(p_min_orders, 0), 0)
  )
  select f.cid,
         f.cname,
         f.cphone,
         f.n_orders,
         f.n_cancelled,
         f.n_items,
         f.revenue_paise,
         f.first_at,
         f.last_at,
         case when f.last_at is null then null
              else (current_date - f.last_at::date)::integer end,
         count(*) over ()
    from filtered f
   order by
     case when p_desc then
       case v_sort
         when 'revenue'    then f.revenue_paise
         when 'orders'     then f.n_orders
         when 'items'      then f.n_items
         when 'last_order' then extract(epoch from f.last_at)::bigint
         else null
       end
     end desc nulls last,
     case when not p_desc then
       case v_sort
         when 'revenue'    then f.revenue_paise
         when 'orders'     then f.n_orders
         when 'items'      then f.n_items
         when 'last_order' then extract(epoch from f.last_at)::bigint
         else null
       end
     end asc nulls last,
     case when v_sort = 'name' and p_desc then f.cname end desc nulls last,
     case when v_sort = 'name' and not p_desc then f.cname end asc nulls last,
     -- Stable tiebreak: without it, equal-revenue customers can swap between
     -- pages and the same person shows up twice while another is never seen.
     f.cid
   limit v_limit offset v_offset;
end
$function$;


create or replace function logistics.admin_customer_totals(p_customer_id uuid)
returns table (
  customer_id           uuid,
  full_name             text,
  phone                 text,
  total_orders          bigint,
  cancelled_orders      bigint,
  total_items           bigint,
  total_revenue_paise   bigint,
  first_order_at        timestamptz,
  last_order_at         timestamptz,
  days_since_last_order integer
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if not logistics.is_admin() then
    raise exception 'admin only: website customer totals are not readable by this role'
      using errcode = 'insufficient_privilege';
  end if;

  if p_customer_id is null then
    raise exception 'p_customer_id is required'
      using errcode = 'invalid_parameter_value';
  end if;

  return query
  select c.id,
         c.full_name,
         c.phone,
         -- Same rule as admin_customers: cancellations are excluded from the
         -- count, items, revenue and dates, and reported separately.
         count(o.id) filter (where o.status <> 'cancelled'),
         count(o.id) filter (where o.status = 'cancelled'),
         coalesce(sum(
           case when o.status <> 'cancelled' then (
             select coalesce(sum(
                      coalesce(
                        nullif(e ->> 'qty', '')::numeric,
                        nullif(e ->> 'quantity', '')::numeric,
                        0
                      )), 0)
               from jsonb_array_elements(
                      case when jsonb_typeof(o.items) = 'array'
                           then o.items else '[]'::jsonb end) e
           ) else 0 end
         ), 0)::bigint,
         coalesce(sum(
           case when o.status <> 'cancelled'
                then round(coalesce(o.total_amount, 0) * 100)
                else 0 end
         ), 0)::bigint,
         min(o.created_at) filter (where o.status <> 'cancelled'),
         max(o.created_at) filter (where o.status <> 'cancelled'),
         case when max(o.created_at) filter (where o.status <> 'cancelled') is null then null
              else (current_date
                    - (max(o.created_at) filter (where o.status <> 'cancelled'))::date)::integer end
    from public.customers c
    left join public.orders o on o.customer_id = c.id
   where c.id = p_customer_id
   group by c.id, c.full_name, c.phone;
end
$function$;


-- ============================================================================
-- PART 3 — sales-callable phone lookup (NOT in the original brief; see below)
-- ============================================================================
-- The brief asks for two functions, and separately asks that sales staff still
-- be able to search by phone while registering an order so it attaches to the
-- right customer — but NOT browse the customer list.
--
-- Those two requirements need a third function. admin_customers() is
-- admin-only by design, and the RESTRICTIVE deny on public.customers blocks a
-- direct read from the anon key entirely, so with only the two functions above
-- a sales user cannot resolve a phone number to a customer at all: order
-- registration could never attach to a website customer.
--
-- This is deliberately a LOOKUP, not a search:
--   * requires at least 10 digits, so it cannot be walked with '9' or ''
--   * matches on the last 10 digits EXACTLY — no prefix, no ILIKE, no wildcard
--   * returns id / name / phone only. No revenue, no order history, no dates
--   * hard LIMIT 5, for the rare shared-number case
-- A sales user therefore has to already know the number to learn the name.
create or replace function logistics.lookup_customer_by_phone(p_phone text)
returns table (
  customer_id uuid,
  full_name   text,
  phone       text
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_last10 text;
begin
  -- admin OR sales. Partners never resolve website customers.
  if not (logistics.is_admin() or logistics.is_sales()) then
    raise exception 'phone lookup is limited to admin and sales'
      using errcode = 'insufficient_privilege';
  end if;

  if length(v_digits) < 10 then
    raise exception 'enter at least 10 digits of the phone number'
      using errcode = 'invalid_parameter_value';
  end if;

  v_last10 := right(v_digits, 10);

  return query
  select c.id, c.full_name, c.phone
    from public.customers c
   where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 10) = v_last10
   order by c.created_at desc nulls last, c.id
   limit 5;
end
$function$;


-- ============================================================================
-- PART 4 — logistics.record_sale_with_items: one order, one header, N lines
-- ============================================================================
-- PRICE AUTHORITY. Two of them exist for one number:
--   * public.products.price_inr          — all six products, what the website
--                                          charges, and what the dashboard
--                                          screens read at runtime.
--   * logistics.price_settings.unit_price — two rows only (multigrain, plain),
--                                          read by get_unit_price() and so by
--                                          record_partner_sale when
--                                          p_unit_price is NULL.
-- They AGREE today: live price_settings rows are 160 / 120, identical to
-- public.products (verified on prod 2026-11-29). The 159 in
-- src/lib/priceSettings.js is a code-level default for a MISSING row, not a
-- stored price. Nothing here depends on them agreeing — this function always
-- passes an explicit p_unit_price — but two authorities for one number is a
-- latent hazard and should be collapsed to one later.
-- WHAT record_partner_sale ACTUALLY DOES (read from prod 2026-11-29, because
-- the design below only makes sense once you know this):
--   It is NOT a "create a sale" call. It is a FIFO DRAWDOWN. It walks the
--   partner's existing logistics.sales rows and logistics.partner_assignments
--   in assignment-date order, incrementing units_sold on rows that have free
--   units and converting partner_assignments into new sales rows as it
--   consumes them. ONE call can touch SEVERAL rows — it returns
--   touched_sales, touched_partner_assignments and last_sale_id.
--
-- So "the header" does not exist in today's model: a 10-unit sale can be
-- spread across three sales rows, none of which owns the order.
--
-- This function therefore does two separate jobs and keeps them separate:
--   1. creates ONE sales row to BE the order header — buyer, date, and the
--      lines hanging off it — carrying ZERO units, because it is an order
--      record and not an assignment of stock.
--   2. delegates the actual stock drawdown, per stock-bearing variant, to
--      logistics.record_partner_sale. That logic is hardened and bounded
--      (agent_stock phases 2-4) and is NOT reimplemented here. Reimplementing
--      a FIFO walk beside the real one is how the two silently diverge.
--
-- Consequences, stated rather than hidden:
--   * the header row has units_assigned = units_sold = multigrain_assigned =
--     plain_assigned = 0. Anything that SUMS units is unaffected. Anything
--     that COUNTS sales rows will see one extra row per order. An order
--     header is identifiable without a new column:
--         exists (select 1 from logistics.sale_items si where si.sale_id = s.id)
--     and only ever has zero units.
--   * buyer details are written ONLY to the header. record_partner_sale is
--     called with NULL buyer fields so it cannot also stamp the buyer onto
--     whichever historical rows its FIFO happens to touch.
--   * only 'multigrain' and 'high-protein' have a stock path. The four newer
--     products (buns, pizza bases) get line items with NO stock accounting
--     behind them, because central_stock / partner_assignments are modelled
--     per variant and only those two variants exist there. An order made up
--     solely of buns draws nothing down. That gap is real and is not closed
--     by this migration.
--   * if the drawdown raises (partner_insufficient_stock), the whole call
--     rolls back, header and lines included. That is intended: a sale that
--     could not be taken out of stock must not leave an order behind.
create or replace function logistics.record_sale_with_items(
  p_partner        uuid,
  p_buyer_name     text    default null,
  p_buyer_contact  text    default null,
  -- [{"slug":"multigrain","qty":2,"unit_price_paise":16000}, ...]
  p_items          jsonb   default '[]'::jsonb,
  p_customer_notes text    default null,
  p_agent_override uuid    default null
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
  r          record;
begin
  if v_role is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  -- Same authorisation rule as record_partner_sale: staff, or the partner
  -- acting for themselves.
  -- NULL-SAFE ON PURPOSE. `v_caller = p_partner` is NULL when auth.uid() has
  -- no JWT subject, and `false or NULL` is NULL, and `if NULL then` does not
  -- fire — so the naive form lets an unidentified caller through. Caught by a
  -- probe where role='partner' and auth.uid() was NULL: the write succeeded.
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

  -- Validate every line BEFORE writing anything. The CHECK constraints on
  -- sale_items would catch most of this, but a clear error naming the bad
  -- line beats a constraint violation naming a column.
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
               when coalesce((e ->> 'unit_price_paise')::numeric, 0) <= 0
                 then 'unit_price_paise must be > 0'
               when not exists (
                      select 1 from public.products p
                       where p.id = e ->> 'slug' and p.is_active
                    )
                 then format('unknown or inactive product %L', e ->> 'slug')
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

  -- 1. the order header: zero units, by design (see the note above).
  insert into logistics.sales (
    trainer_id, agent_id,
    units_assigned, units_sold, retracted_units,
    multigrain_assigned, plain_assigned,
    date_of_assignment, purchase_date,
    buyer_name, buyer_contact, customer_notes
  ) values (
    p_partner, p_agent_override,
    0, 0, 0,
    0, 0,
    current_date, current_date,
    p_buyer_name, p_buyer_contact, p_customer_notes
  ) returning id into v_header;

  -- 2. the lines. product_name is snapshotted from the catalogue AS IT IS NOW,
  --    so a later rename does not rewrite history.
  insert into logistics.sale_items
    (sale_id, product_slug, product_name, qty, unit_price_paise)
  select v_header,
         e ->> 'slug',
         coalesce(p.name, e ->> 'slug'),
         (e ->> 'qty')::integer,
         (e ->> 'unit_price_paise')::integer
    from jsonb_array_elements(p_items) e
    left join public.products p on p.id = e ->> 'slug';

  -- 3. stock drawdown, only for the two variants that HAVE stock.
  --    Buyer fields are deliberately NULL here; the buyer belongs to the
  --    header, not to whichever rows the FIFO walk touches.
  for r in
    select e ->> 'slug'                      as slug,
           (e ->> 'qty')::integer            as qty,
           (e ->> 'unit_price_paise')::numeric as paise
      from jsonb_array_elements(p_items) e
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
        -- rupees: record_partner_sale and sales.unit_price are both numeric
        -- rupees, while sale_items is paise. Convert once, here.
        p_unit_price     => r.paise / 100.0,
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


-- A SECURITY DEFINER function is executable by PUBLIC the moment it is created.
-- Revoke first, then grant narrowly — the is_admin() guard inside is the real
-- gate, but an un-revoked function is one `is_admin()` regression away from
-- being an open customer-list endpoint.
revoke all on function logistics.admin_customers(text, integer, integer, text, boolean, integer) from public;
revoke all on function logistics.admin_customer_totals(uuid) from public;
revoke all on function logistics.lookup_customer_by_phone(text) from public;
revoke all on function logistics.record_sale_with_items(uuid, text, text, jsonb, text, uuid) from public;

grant execute on function logistics.admin_customers(text, integer, integer, text, boolean, integer) to authenticated;
grant execute on function logistics.admin_customer_totals(uuid) to authenticated;
grant execute on function logistics.lookup_customer_by_phone(text) to authenticated;
grant execute on function logistics.record_sale_with_items(uuid, text, text, jsonb, text, uuid) to authenticated;


-- ------------------------------------------------- the silent-failure tripwire
-- Turns "returns zero rows forever" into "this migration refused to apply".
do $$
declare
  v_owner    name;
  v_bypass   boolean;
  v_forced   boolean;
begin
  select pg_get_userbyid(p.proowner) into v_owner
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'logistics' and p.proname = 'admin_customers';

  select r.rolbypassrls into v_bypass from pg_roles r where r.rolname = v_owner;

  select bool_or(c.relforcerowsecurity) into v_forced
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('customers', 'orders');

  if v_forced and not coalesce(v_bypass, false) then
    raise exception
      'logistics.admin_customers is owned by % which lacks BYPASSRLS, and '
      'public.customers/orders have FORCE ROW LEVEL SECURITY. The function '
      'would silently return 0 rows. Recreate it as a BYPASSRLS role '
      '(postgres).', v_owner
      using errcode = 'insufficient_privilege';
  end if;

  raise notice 'definer owner=% bypassrls=% force_rls=% — ok', v_owner, v_bypass, v_forced;
end $$;


commit;


-- ============================================================================
-- POST-APPLY VERIFICATION (run separately, read-only)
-- ============================================================================
-- select count(*) as lines, count(distinct sale_id) as sales from logistics.sale_items;
--   expect lines = 12, sales = 12
--
-- select product_slug, sum(qty) qty, count(*) lines
--   from logistics.sale_items group by 1 order by 1;
--   expect multigrain and high-protein only
--
-- -- totals must survive the round trip
-- select (select sum(multigrain_assigned + plain_assigned) from logistics.sales) as from_sales,
--        (select sum(qty) from logistics.sale_items)                            as from_items;
--   expect the two to be equal
--
-- select * from logistics.admin_customers(null, 5, 0);           -- as an ADMIN
-- select * from logistics.admin_customers(null, 5, 0, 'orders', true, 2);
-- select count(*) from logistics.admin_customers(null, 200, 0, 'revenue', true, 2);
--   expect 200-capped; the repeat population (2+ NON-CANCELLED orders) was
--   186 on 2026-11-29
--
-- -- as a NON-ADMIN (sales/partner) both must raise insufficient_privilege,
-- -- NOT return an empty set:
-- select * from logistics.admin_customers(null, 5, 0);
-- ============================================================================
