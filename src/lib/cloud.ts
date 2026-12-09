import { createClient, RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { DatabaseState, Tenant, User, UserRole } from '../types/database';
import { buildDatabaseState, ChangeSet, TABLES, TableName } from './changeset';
import { canReadTable, normalizeRole } from './permissions';

/**
 * Supabase connection. Set these two values in a `.env.local` file
 * (see .env.example). Without them the app runs in Local Mode and keeps
 * data in this browser only.
 */
const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const supabase: SupabaseClient | null =
  url && anonKey ? createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true } }) : null;

export const isCloudMode = supabase !== null;

const PAGE = 1000;

/** Who the signed-in login is: a tenant user, the Super Admin, or nobody known. */
export interface WhoAmI {
  super_admin: boolean;
  tenant_id: string | null;
  tenant_name: string | null;
  tenant_active: boolean;
  user_id: string | null;
  role: UserRole | null;
}

export async function whoAmI(client: SupabaseClient): Promise<WhoAmI> {
  const { data, error } = await client.rpc('jwms_whoami');
  if (error) throw new Error(error.message);
  const d = (data || {}) as Record<string, unknown>;
  return {
    super_admin: !!d.super_admin,
    tenant_id: (d.tenant_id as string) || null,
    tenant_name: (d.tenant_name as string) || null,
    tenant_active: d.tenant_active !== false,
    user_id: (d.user_id as string) || null,
    role: d.role ? normalizeRole(d.role as string) : null,
  };
}

/**
 * Every table of this app is named jwms_<name> in the database, so it can share a
 * Supabase project with other apps without touching their tables.
 */
export const DB_PREFIX = 'jwms_';
export const dbTable = (table: string) => DB_PREFIX + table;

async function fetchTable(client: SupabaseClient, table: TableName): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = client.from(dbTable(table)).select('*').range(from, from + PAGE - 1);
    if (table !== 'shop_settings') q = q.order('created_at', { ascending: false }).order('id');
    const { data, error } = await q;
    if (error) {
      // PGRST205 = the table is not in the database yet: the app is newer than the database setup.
      if (error.code === 'PGRST205' || /could not find the table/i.test(error.message)) {
        throw new Error(
          `The database is not updated for this version of the app (table ${dbTable(table)} is missing). ` +
            'Run supabase/schema.sql again in the Supabase SQL editor, then sign in again.'
        );
      }
      throw new Error(`Could not load ${table}: ${error.message}`);
    }
    all.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

/** Tables the role may read (the database answers 403 for the others). */
export function readableTables(role: UserRole): TableName[] {
  return (['shop_settings', ...TABLES] as TableName[]).filter((t) => canReadTable(role, t));
}

/** Loads the signed-in user's shop (tenant). Rows are already limited to that tenant by the database. */
export async function loadCloudDatabase(client: SupabaseClient, role: UserRole): Promise<DatabaseState | null> {
  const names = readableTables(role);
  const results = await Promise.all(names.map((t) => fetchTable(client, t)));
  const rows = Object.fromEntries(names.map((t, i) => [t, results[i]])) as Record<TableName, Record<string, unknown>[]>;
  return buildDatabaseState(rows);
}

/** Saves one action's changes in a single database transaction. */
export async function pushChanges(client: SupabaseClient, changes: ChangeSet): Promise<void> {
  const { error } = await client.rpc('jwms_apply_changeset', { p_changes: changes });
  if (error) throw new Error(friendlyDbError(error.message));
}

/** Hands out the next purchase serial numbers for a supplier (atomic, per tenant). */
export async function reserveCloudSerials(client: SupabaseClient, supplierId: string, count: number): Promise<string[]> {
  const { data, error } = await client.rpc('jwms_reserve_serials', { p_supplier_id: supplierId, p_count: count });
  if (error) throw new Error(friendlyDbError(error.message));
  return (data as string[]) || [];
}

/**
 * Live updates: when another counter of the same shop saves something, call
 * onChange. Supabase Realtime applies the same row level security, so only
 * this tenant's rows ever arrive.
 */
export function subscribeToTenant(client: SupabaseClient, tenantId: string, role: UserRole, onChange: () => void): () => void {
  let channel: RealtimeChannel = client.channel(`tenant-${tenantId}`);
  for (const table of readableTables(role)) {
    channel = channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: dbTable(table), filter: `tenant_id=eq.${tenantId}` },
      () => onChange()
    );
  }
  channel.subscribe();
  return () => {
    client.removeChannel(channel);
  };
}

// ---------------------------------------------------------------------
// Super Admin (tenant management). Every function checks is_super_admin()
// in the database; for anybody else it answers 403.
// ---------------------------------------------------------------------

export interface TenantSummary extends Tenant {
  admins: Pick<User, 'id' | 'name' | 'email' | 'active'>[];
}

export async function saListTenants(client: SupabaseClient): Promise<TenantSummary[]> {
  const { data, error } = await client.rpc('jwms_sa_list_tenants');
  if (error) throw new Error(error.message);
  return ((data as TenantSummary[]) || []).map((t) => ({ ...t, admins: t.admins || [] }));
}

export async function saSaveTenant(
  client: SupabaseClient,
  t: { id?: string; code: string; name: string; active: boolean }
): Promise<string> {
  const { data, error } = await client.rpc('jwms_sa_save_tenant', {
    p_id: t.id || null,
    p_code: t.code,
    p_name: t.name,
    p_active: t.active,
  });
  if (error) throw new Error(friendlyDbError(error.message));
  return data as string;
}

export async function saAddTenantAdmin(
  client: SupabaseClient,
  tenantId: string,
  name: string,
  email: string
): Promise<void> {
  const { error } = await client.rpc('jwms_sa_add_tenant_admin', { p_tenant_id: tenantId, p_name: name, p_email: email });
  if (error) throw new Error(friendlyDbError(error.message));
}

export function friendlyDbError(message: string): string {
  if (/ux_stock_serial/.test(message)) return 'This certificate / serial number already exists in stock.';
  if (/ux_sale_items_active_stock/.test(message)) return 'This coin/bar has already been sold on another bill.';
  if (/ux_sales_invoice_number/.test(message)) return 'Another counter saved a bill at the same moment, so this bill was not saved. Your items are still in the bill: check them and save again.';
  if (/ux_purchases_number/.test(message)) return 'Another purchase took this number at the same moment. Please save again.';
  if (/ux_urd_number/.test(message)) return 'Another URD bill took this number at the same moment. Please save again.';
  if (/stock_items_pkey/.test(message)) return 'Another device added stock at the same moment. Please save again.';
  if (/ux_products_sku/.test(message)) return 'This SKU code already exists.';
  if (/ux_stores_code/.test(message)) return 'A store with this code already exists.';
  if (/ux_users_email/.test(message)) return 'This email is already used by another login.';
  if (/ux_tenants_code/.test(message)) return 'A tenant with this code already exists.';
  return message;
}
