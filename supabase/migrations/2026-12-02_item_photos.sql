-- =====================================================================
-- Migration: item photos (2026-12-02)
--
-- Adds optional photos for products (catalogue items / SKUs) and for single
-- stock units (one certificate / serial number). Existing data is untouched:
-- items without a photo keep working exactly as before.
--
-- How to apply on an EXISTING Supabase project: SQL Editor → paste this file
-- → Run. It is safe to run more than once. (New projects get the same
-- objects from supabase/schema.sql.)
--
-- Storage approach
-- * Photos live in their own table, NOT in products / stock_items, so the
--   app's full data load stays exactly as small as before. The app loads only
--   the (id, updated_at) index up front and fetches a photo when a screen
--   needs it.
-- * The browser resizes (max 640 px) and compresses (WebP, ~20–60 KB) every
--   photo before upload. The database refuses anything over ~300 KB, so a
--   full-size camera original can never be stored.
-- * id = '<owner_type>:<owner_id>' and a real foreign key to products or
--   stock_items, so each photo is tied to exactly one item. Deleting /
--   resetting the item removes its photo.
-- =====================================================================

create table if not exists public.item_photos (
  id text primary key,
  owner_type text not null check (owner_type in ('product', 'stock_item')),
  product_id text references public.products(id) on delete cascade,
  stock_item_id text references public.stock_items(id) on delete cascade,
  data_url text not null,
  mime_type text not null check (mime_type in ('image/webp', 'image/jpeg', 'image/png')),
  width integer not null check (width between 1 and 2048),
  height integer not null check (height between 1 and 2048),
  size_bytes integer not null check (size_bytes > 0),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint item_photos_owner_check check (
    (owner_type = 'product' and product_id is not null and stock_item_id is null and id = 'product:' || product_id)
    or (owner_type = 'stock_item' and stock_item_id is not null and product_id is null and id = 'stock_item:' || stock_item_id)
  ),
  constraint item_photos_data_url_check check (
    left(data_url, 23) ~ '^data:image/(webp|jpeg|png);base64,' and length(data_url) <= 400000
  )
);
create unique index if not exists ux_item_photos_product on public.item_photos (product_id) where product_id is not null;
create unique index if not exists ux_item_photos_stock on public.item_photos (stock_item_id) where stock_item_id is not null;

-- Read: any active shop user. Write: only through the two functions below.
alter table public.item_photos enable row level security;
drop policy if exists "shop users can read" on public.item_photos;
create policy "shop users can read" on public.item_photos for select to authenticated using (public.app_role() is not null);

-- Add or replace the photo of a product / stock unit (owner and staff).
create or replace function public.save_item_photo(
  p_owner_type text, p_owner_id text, p_data_url text, p_mime_type text, p_width integer, p_height integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id text := p_owner_type || ':' || p_owner_id;
  v_now timestamptz := now();
  v_size integer;
begin
  if public.app_role() is null then
    raise exception 'Your login is not an active user of this shop. Ask the owner to add your email in Settings.';
  end if;
  if p_owner_type not in ('product', 'stock_item') or coalesce(p_owner_id, '') = '' then
    raise exception 'Unknown item for this photo.';
  end if;
  if length(coalesce(p_data_url, '')) > 400000 then
    raise exception 'Photo too large. Please use a smaller picture.';
  end if;
  if p_owner_type = 'product' and not exists (select 1 from public.products where id = p_owner_id) then
    raise exception 'Item not saved yet.';
  end if;
  if p_owner_type = 'stock_item' and not exists (select 1 from public.stock_items where id = p_owner_id) then
    raise exception 'Item not saved yet.';
  end if;
  v_size := greatest(1, (length(p_data_url) - position(',' in p_data_url)) * 3 / 4);
  insert into public.item_photos as t
    (id, owner_type, product_id, stock_item_id, data_url, mime_type, width, height, size_bytes, created_by, created_at, updated_at)
  values
    (v_id, p_owner_type,
     case when p_owner_type = 'product' then p_owner_id end,
     case when p_owner_type = 'stock_item' then p_owner_id end,
     p_data_url, p_mime_type, p_width, p_height, v_size, coalesce(public.app_user_name(), ''), v_now, v_now)
  on conflict (id) do update set
    data_url = excluded.data_url, mime_type = excluded.mime_type, width = excluded.width,
    height = excluded.height, size_bytes = excluded.size_bytes, created_by = excluded.created_by,
    updated_at = v_now;
  return jsonb_build_object('id', v_id, 'updated_at', v_now);
end $$;

create or replace function public.delete_item_photo(p_owner_type text, p_owner_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.app_role() is null then
    raise exception 'Your login is not an active user of this shop. Ask the owner to add your email in Settings.';
  end if;
  delete from public.item_photos where id = p_owner_type || ':' || p_owner_id;
end $$;

-- "Load sample data" / "Restore backup" must also clear photos (item_photos
-- references products and stock_items, so it has to be in the same TRUNCATE).
create or replace function public.reset_business_data() returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.app_role() is distinct from 'owner' then
    raise exception 'Only the Owner can reset data.';
  end if;
  perform set_config('sirija.allow_reset', 'on', true);
  truncate public.item_photos, public.stock_movements, public.payments, public.returns, public.sale_items,
           public.stock_items, public.sales, public.purchase_items, public.purchases,
           public.customers, public.suppliers, public.products, public.metal_rates,
           public.shop_settings;
end $$;

revoke all on function public.save_item_photo(text, text, text, text, integer, integer) from public, anon;
revoke all on function public.delete_item_photo(text, text) from public, anon;
grant execute on function public.save_item_photo(text, text, text, text, integer, integer) to authenticated;
grant execute on function public.delete_item_photo(text, text) to authenticated;
grant select on public.item_photos to authenticated;
