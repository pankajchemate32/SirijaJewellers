import { createEmptyDatabase, createSeedDatabase, createTenantDatabase } from '../data/seedData';
import { DatabaseState, SALE_PAYMENT_MODES, Tenant } from '../types/database';
import { createId } from '../utils/format';
import { normalizeRole } from './permissions';

/**
 * Local Mode storage (no Supabase): every tenant keeps its own database in this
 * browser under its own key, so tenants never see each other's data here either.
 *
 *   sirija_tenants_v1          list of tenants
 *   sirija_db_v1::<tenant id>  that tenant's data
 *   sirija_session_v1          who is signed in
 *
 * Data saved before tenants existed (key sirija_db_v1) becomes the Serija tenant.
 */

const TENANTS_KEY = 'sirija_tenants_v1';
const LEGACY_DB_KEY = 'sirija_db_v1';
const LEGACY_AUTH_KEY = 'sirija_user_id_v1';
const SESSION_KEY = 'sirija_session_v1';
export const FIRST_TENANT_ID = 'serija';

const dbKey = (tenantId: string) => `${LEGACY_DB_KEY}::${tenantId}`;

export type LocalSession = { kind: 'user'; tenantId: string; userId: string } | { kind: 'super' } | null;

/** Local Mode Super Admin login, only when both values are set in .env.local (never hard-coded). */
export const localSuperAdmin = (() => {
  const email = (import.meta.env.VITE_SUPERADMIN_EMAIL as string | undefined)?.trim().toLowerCase();
  const pin = (import.meta.env.VITE_SUPERADMIN_PIN as string | undefined)?.trim();
  return email && pin ? { email, pin } : null;
})();

/** Brings data saved by an older version of the app up to date (roles, stores, URD, payment modes). */
export function upgradeDatabase(raw: DatabaseState): DatabaseState {
  const blank = createEmptyDatabase();
  const db = { ...blank, ...raw } as DatabaseState;
  for (const key of Object.keys(blank) as (keyof DatabaseState)[]) {
    if (Array.isArray(blank[key]) && !Array.isArray(db[key])) (db as unknown as Record<string, unknown>)[key] = [];
  }
  db.next_urd_seq = Number(db.next_urd_seq) || 1;
  db.users = db.users.map((u) => (u.role === normalizeRole(u.role) ? u : { ...u, role: normalizeRole(u.role) }));
  db.customers = db.customers.map((c) => (c.pan === undefined ? { ...c, pan: c.gstin ? c.gstin.slice(2, 12) : '' } : c));
  if (!db.stores.length) {
    const now = new Date().toISOString();
    db.stores = [{ id: 'store_main', code: 'MAIN', name: 'Main Store', address: '', active: true, created_at: now, updated_at: now }];
  }
  const mainStore = db.stores[0].id;
  if (db.stock_items.some((s) => s.store_id === undefined)) {
    db.stock_items = db.stock_items.map((s) => (s.store_id === undefined ? { ...s, store_id: mainStore } : s));
  }
  const modes = db.shop_settings.enabled_payment_modes || [];
  if (!modes.includes('Pine Labs Machine') || !modes.includes('URD (Old Gold)')) {
    db.shop_settings = { ...db.shop_settings, enabled_payment_modes: [...SALE_PAYMENT_MODES] };
  }
  return db;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function listLocalTenants(): Tenant[] {
  const saved = readJson<Tenant[]>(TENANTS_KEY);
  if (saved && saved.length) return saved;
  const now = new Date().toISOString();
  const first: Tenant[] = [{ id: FIRST_TENANT_ID, code: 'SERIJA', name: 'Serija', active: true, created_at: now, updated_at: now }];
  localStorage.setItem(TENANTS_KEY, JSON.stringify(first));
  // Move data from before tenants existed into the first tenant.
  const legacy = localStorage.getItem(LEGACY_DB_KEY);
  if (legacy && !localStorage.getItem(dbKey(FIRST_TENANT_ID))) {
    localStorage.setItem(dbKey(FIRST_TENANT_ID), legacy);
    localStorage.removeItem(LEGACY_DB_KEY);
  }
  return first;
}

export function saveLocalTenants(tenants: Tenant[]): void {
  localStorage.setItem(TENANTS_KEY, JSON.stringify(tenants));
}

export function loadLocalTenantDb(tenantId: string): DatabaseState {
  listLocalTenants();
  const parsed = readJson<DatabaseState>(dbKey(tenantId));
  if (parsed && Array.isArray(parsed.products) && parsed.shop_settings) return upgradeDatabase(parsed);
  if (tenantId === FIRST_TENANT_ID) return createSeedDatabase();
  return createEmptyDatabase();
}

export function saveLocalTenantDb(tenantId: string, db: DatabaseState): void {
  localStorage.setItem(dbKey(tenantId), JSON.stringify(db));
}

export function readLocalSession(): LocalSession {
  const s = readJson<LocalSession>(SESSION_KEY);
  if (s) return s;
  const legacyUser = localStorage.getItem(LEGACY_AUTH_KEY);
  if (legacyUser && legacyUser !== 'SIGNED_OUT') return { kind: 'user', tenantId: FIRST_TENANT_ID, userId: legacyUser };
  return null;
}

export function writeLocalSession(session: LocalSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  localStorage.removeItem(LEGACY_AUTH_KEY);
}

/** Finds the active user with this email + PIN in any active tenant. */
export function findLocalLogin(email: string, pin: string): { tenantId: string; userId: string } | null {
  const q = email.trim().toLowerCase();
  for (const t of listLocalTenants()) {
    if (!t.active) continue;
    const db = loadLocalTenantDb(t.id);
    const u = db.users.find((x) => x.active && x.email.toLowerCase() === q && x.pin === pin.trim());
    if (u) return { tenantId: t.id, userId: u.id };
  }
  return null;
}

export function emailUsedLocally(email: string): boolean {
  const q = email.trim().toLowerCase();
  if (localSuperAdmin?.email === q) return true;
  return listLocalTenants().some((t) => loadLocalTenantDb(t.id).users.some((u) => u.email.toLowerCase() === q));
}

/** Creates or edits a tenant (Super Admin, Local Mode). */
export function saveLocalTenant(input: { id?: string; code: string; name: string; active: boolean }): { ok: boolean; error?: string; id?: string } {
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!code || !name) return { ok: false, error: 'Tenant code and name are required.' };
  if (!/^[A-Z0-9_-]{2,20}$/.test(code)) return { ok: false, error: 'Code: 2 to 20 letters, digits, - or _.' };
  const tenants = listLocalTenants();
  if (tenants.some((t) => t.code === code && t.id !== input.id)) return { ok: false, error: 'A tenant with this code already exists.' };
  const now = new Date().toISOString();
  if (input.id) {
    saveLocalTenants(tenants.map((t) => (t.id === input.id ? { ...t, code, name, active: input.active, updated_at: now } : t)));
    return { ok: true, id: input.id };
  }
  const id = createId('tnt');
  saveLocalTenants([...tenants, { id, code, name, active: input.active, created_at: now, updated_at: now }]);
  return { ok: true, id };
}

/** Adds an Admin user to a tenant (Super Admin, Local Mode). The tenant's data is created if it has none yet. */
export function addLocalTenantAdmin(tenantId: string, name: string, email: string, pin: string): { ok: boolean; error?: string } {
  const tenant = listLocalTenants().find((t) => t.id === tenantId);
  if (!tenant) return { ok: false, error: 'Tenant not found.' };
  const cleanEmail = email.trim().toLowerCase();
  if (!name.trim() || !cleanEmail || pin.trim().length < 4) return { ok: false, error: 'Name, email and a PIN of at least 4 digits are required.' };
  if (emailUsedLocally(cleanEmail)) return { ok: false, error: 'This email is already used by another login.' };
  const admin = { id: createId('usr'), name: name.trim(), email: cleanEmail, pin: pin.trim() };
  const existing = readJson<DatabaseState>(dbKey(tenantId));
  if (!existing) {
    saveLocalTenantDb(tenantId, createTenantDatabase({ shopName: tenant.name, admin }));
    return { ok: true };
  }
  const db = upgradeDatabase(existing);
  const now = new Date().toISOString();
  db.users = [...db.users, { ...admin, role: 'admin', active: true, created_at: now, updated_at: now }];
  saveLocalTenantDb(tenantId, db);
  return { ok: true };
}

export function localTenantAdmins(tenantId: string) {
  const raw = readJson<DatabaseState>(dbKey(tenantId));
  if (!raw && tenantId !== FIRST_TENANT_ID) return [];
  return loadLocalTenantDb(tenantId)
    .users.filter((u) => u.role === 'admin')
    .map(({ id, name, email, active }) => ({ id, name, email, active }));
}
