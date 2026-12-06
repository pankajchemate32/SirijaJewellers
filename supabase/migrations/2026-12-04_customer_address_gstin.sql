-- =====================================================================
-- Migration: customer address, GSTIN and PAN (2026-12-04)
--
-- 1. sales.customer_address: the customer's address as printed on the bill
--    (a snapshot, like customer_name / customer_mobile / customer_gstin).
-- 2. customers.pan and sales.customer_pan: the app has one "GSTIN / PAN"
--    field. A 15-character entry is stored in gstin, a 10-character entry in
--    pan. With a GSTIN, pan is filled with the PAN inside it (characters 3 to
--    12), so either can be pulled on its own:
--        select name, gstin from customers where gstin <> '';
--        select name, pan   from customers where pan   <> '';
-- 3. Format checks on customers (GSTIN, PAN, and PAN = the one in the
--    GSTIN). Added NOT VALID, so rows already in the database are not
--    checked; only new or edited customers are. The app checks the same
--    rules before saving.
-- 4. Existing customers with a valid GSTIN get their PAN filled in.
--    Old bills get '' and simply show no address / PAN.
--
-- How to apply on an EXISTING Supabase project: SQL Editor → paste this file
-- → Run. It is safe to run more than once. (New projects get the same
-- objects from supabase/schema.sql.)
--
-- IMPORTANT: run this together with deploying the new app version. Before it
-- runs, the new app still works (the database ignores the new fields). After
-- it runs, an OLD app version can no longer save customers or bills, because
-- it does not send the new columns.
-- =====================================================================

alter table public.sales
  add column if not exists customer_address text not null default '';
alter table public.sales
  add column if not exists customer_pan text not null default '';
alter table public.customers
  add column if not exists pan text not null default '';

-- Fill PAN from GSTIN for customers (and bills) that already have a valid GSTIN.
update public.customers
   set pan = substr(gstin, 3, 10)
 where pan = '' and gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';
update public.sales
   set customer_pan = substr(customer_gstin, 3, 10)
 where customer_pan = '' and customer_gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'customers_gstin_format' and conrelid = 'public.customers'::regclass) then
    alter table public.customers
      add constraint customers_gstin_format
      check (gstin = '' or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$')
      not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'customers_pan_format' and conrelid = 'public.customers'::regclass) then
    alter table public.customers
      add constraint customers_pan_format
      check (pan = '' or pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$')
      not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'customers_pan_matches_gstin' and conrelid = 'public.customers'::regclass) then
    alter table public.customers
      add constraint customers_pan_matches_gstin
      check (gstin = '' or pan = substr(gstin, 3, 10))
      not valid;
  end if;
end $$;
