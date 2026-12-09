import { NavSection, UserRole } from '../types/database';

/**
 * Who may open which screen and do which action.
 *
 * This is the app-side copy of the rules. The database enforces the same
 * rules again (apply_changeset and row level security in supabase/schema.sql),
 * so hiding a button is never the only protection.
 */

export const ROLES: UserRole[] = ['admin', 'manager', 'purchase', 'sales'];

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  manager: 'Manager',
  purchase: 'Purchase',
  sales: 'Sales',
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: 'Everything, including application settings and users',
  manager: 'Everything except application settings',
  purchase: 'Purchase bills, suppliers and inventory',
  sales: 'Sales bills, URD bills and customers',
};

const ALL: UserRole[] = ['admin', 'manager', 'purchase', 'sales'];
const MGMT: UserRole[] = ['admin', 'manager'];
const BUY: UserRole[] = ['admin', 'manager', 'purchase'];
const SELL: UserRole[] = ['admin', 'manager', 'sales'];

/** Screens in the main menu, and the roles that may open them. */
export const SECTION_ROLES: Record<NavSection, UserRole[]> = {
  dashboard: MGMT,
  sales: SELL,
  urd: SELL,
  customers: SELL,
  purchases: BUY,
  suppliers: BUY,
  inventory: BUY,
  masters: MGMT,
  reports: MGMT,
  audit: ['admin'],
  // Managers open Settings for rates, users and backups; only Admin can change application settings.
  settings: MGMT,
};

export type Action =
  | 'settings.edit' // shop details, branding, invoice and tax settings, serial number rules
  | 'users.manage'
  | 'users.manageAdmins'
  | 'rates.edit'
  | 'data.replace' // load sample data / restore backup
  | 'stock.adjust'
  | 'stock.quickAdd' // add a missing item to stock from a sales bill
  | 'stock.move'
  | 'purchase.create'
  | 'purchase.reverse'
  | 'sale.create'
  | 'urd.create'
  | 'urd.cancel'
  | 'stores.manage'
  | 'reports.view'
  | 'bill.edit' // change a saved sales bill or completed purchase
  | 'audit.view';

const ACTION_ROLES: Record<Action, UserRole[]> = {
  'settings.edit': ['admin'],
  'users.manage': MGMT,
  'users.manageAdmins': ['admin'],
  'rates.edit': MGMT,
  'data.replace': ['admin'],
  'stock.adjust': MGMT,
  'stock.quickAdd': SELL,
  'stock.move': BUY,
  'purchase.create': BUY,
  'purchase.reverse': MGMT,
  'sale.create': SELL,
  'urd.create': SELL,
  'urd.cancel': MGMT,
  'stores.manage': MGMT,
  'reports.view': MGMT,
  'bill.edit': ['admin'],
  'audit.view': ['admin'],
};

/** Reads the old role names saved before roles were split. */
export function normalizeRole(role: string | null | undefined): UserRole {
  if (role === 'owner') return 'admin';
  if (role === 'staff') return 'sales';
  return (ALL as string[]).includes(role || '') ? (role as UserRole) : 'sales';
}

export function canOpen(role: UserRole | null | undefined, section: NavSection): boolean {
  return !!role && SECTION_ROLES[section].includes(role);
}

export function can(role: UserRole | null | undefined, action: Action): boolean {
  return !!role && ACTION_ROLES[action].includes(role);
}

/** Screens of the main menu in display order, filtered to what the role may open. */
export const NAV_ORDER: NavSection[] = [
  'dashboard',
  'sales',
  'urd',
  'purchases',
  'inventory',
  'customers',
  'suppliers',
  'masters',
  'reports',
  'audit',
  'settings',
];

export function allowedSections(role: UserRole | null | undefined): NavSection[] {
  return NAV_ORDER.filter((s) => canOpen(role, s));
}

/** The page a user lands on after signing in. */
export function homeSection(role: UserRole | null | undefined): NavSection {
  return allowedSections(role)[0] ?? 'dashboard';
}

/**
 * Tables each role may read. Must match can_read() in supabase/schema.sql:
 * the app loads only these, because the database answers 403 for the rest.
 */
export const TABLE_READ_ROLES: Record<string, UserRole[]> = {
  users: ALL, // non-managers only receive their own row
  shop_settings: ALL,
  metal_rates: ALL,
  products: ALL,
  stock_items: ALL,
  stores: ALL,
  payments: ALL, // filtered by type: purchase role sees purchase payments, sales role sale/refund payments
  suppliers: BUY,
  purchases: BUY,
  purchase_items: BUY,
  stock_movements: BUY,
  store_transfers: BUY,
  serial_prefix_rules: BUY,
  customers: SELL,
  sales: SELL,
  sale_items: SELL,
  returns: SELL,
  urd_bills: SELL,
  urd_bill_items: SELL,
  urd_adjustments: SELL,
  audit_logs: ['admin'],
  invoice_attachments: ALL,
  serial_counters: [], // Online Mode: server only
};

export function canReadTable(role: UserRole | null | undefined, table: string): boolean {
  return !!role && (TABLE_READ_ROLES[table] ?? []).includes(role);
}
