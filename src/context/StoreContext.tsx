import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createEmptyDatabase, createSeedDatabase } from '../data/seedData';
import {
  isCloudMode,
  loadCloudDatabase,
  pushChanges,
  reserveCloudSerials,
  saAddTenantAdmin,
  saListTenants,
  saSaveTenant,
  subscribeToTenant,
  supabase,
  TenantSummary,
  whoAmI,
} from '../lib/cloud';
import { ChangeSet, diffDatabase, isEmptyChangeSet } from '../lib/changeset';
import {
  addLocalTenantAdmin,
  emailUsedLocally,
  findLocalLogin,
  FIRST_TENANT_ID,
  listLocalTenants,
  loadLocalTenantDb,
  localSuperAdmin,
  localTenantAdmins,
  readLocalSession,
  saveLocalTenant,
  saveLocalTenantDb,
  upgradeDatabase,
  writeLocalSession,
} from '../lib/localTenants';
import { Action, can, ROLE_LABELS } from '../lib/permissions';
import { cleanPrefix, matchSerialRule, nextSerials } from '../lib/serials';
import { allocateUrd, urdLineAmount, usedOnBill } from '../lib/urd';
import { announcePhotosChanged, isValidBackupPhoto, photoBackend } from '../lib/photos';
import { isUsernameEmail, loginIdToEmail, normalizeUsername, usernameError, usernameToEmail } from '../lib/username';
import { makeAuditLog } from '../lib/audit';
import { attachmentBackend } from '../lib/attachments';
import { clearTransactions, ClearDataOptions } from '../lib/clearData';
import { applyPurchaseEdit, applySaleEdit, planPurchaseEdit, planSaleEdit, SaleEditInput } from '../lib/billEdit';
import {
  Customer,
  DatabaseState,
  MetalRate,
  MetalType,
  Payment,
  PaymentMode,
  Product,
  Purchase,
  PurchaseItem,
  ReturnResolution,
  Sale,
  SaleItem,
  SalesReturn,
  SerialPrefixRule,
  ShopSettings,
  StockItem,
  Store,
  StoreTransfer,
  UrdAdjustment,
  UrdBill,
  UrdBillItem,
  URD_MODE,
  StockMovement,
  StockStatus,
  Supplier,
  TaxMode,
  User,
  UserRole,
} from '../types/database';
import { calculateTaxBreakdown, createId, resolveTaxIds, round2, todayISO } from '../utils/format';


export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
}

export interface PurchaseLineInput {
  product_id: string;
  quantity: number;
  rate_per_gram: number;
  making_charges: number;
  discount: number;
  gst_rate: number;
  serial_numbers: string[];
}

export interface SavePurchaseInput {
  id?: string;
  supplier_id: string;
  supplier_invoice_number: string;
  purchase_date: string;
  tax_mode: TaxMode;
  gst_rate: number;
  payment_mode: PaymentMode;
  amount_paid: number;
  notes: string;
  attachment_name?: string;
  attachment_data_url?: string;
  confirmImmediately: boolean;
  /** Store the stock is received into (defaults to the first active store). */
  store_id?: string | null;
  items: PurchaseLineInput[];
}

export interface SaleLineInput {
  stock_item_id: string;
  rate_per_gram: number;
  making_charges: number;
  discount: number;
  gst_rate: number;
}

export interface SplitPaymentInput {
  mode: PaymentMode;
  amount: number;
  reference_no?: string;
  notes?: string;
}

export interface UrdLineInput {
  description: string;
  gross_weight: number;
  net_weight: number;
  purity: string;
  rate_per_gram: number;
  /** Optional: when not given, net weight x rate. */
  amount?: number;
}

export interface SaveUrdBillInput {
  customer_id: string;
  urd_date: string;
  notes: string;
  items: UrdLineInput[];
}

export interface TenantAdminApi {
  listTenants: () => Promise<TenantSummary[]>;
  saveTenant: (t: { id?: string; code: string; name: string; active: boolean }) => Promise<{ ok: boolean; error?: string }>;
  /** pin is used in Local Mode only; online the new Admin signs up with this email and picks a password. */
  addTenantAdmin: (tenantId: string, name: string, email: string, pin: string) => Promise<{ ok: boolean; error?: string }>;
}

export interface CreateSaleInput {
  sale_date: string;
  customer_id: string | null;
  customer_name: string;
  customer_mobile: string;
  customer_gstin: string;
  /** PAN from the GSTIN / PAN field ('' when blank). With a GSTIN the PAN inside it is used. */
  customer_pan: string;
  customer_address: string;
  /** New customer only: true saves them to the customer list; false bills them as a one-off (walk-in). */
  save_new_customer?: boolean;
  tax_mode: TaxMode;
  gst_rate: number;
  notes: string;
  items: SaleLineInput[];
  payments: SplitPaymentInput[];
}

export interface ProcessReturnInput {
  sale_id: string;
  sale_item_id: string;
  return_date: string;
  reason: string;
  resolution: ReturnResolution;
  refund_amount: number;
  refund_mode: PaymentMode;
  restock_to_available: boolean;
}

export interface MmtcImportRowInput {
  sku_code: string;
  product_name: string;
  metal: MetalType;
  purity: string;
  weight_grams: number;
  serial_number: string;
  type: 'Coin' | 'Bar';
  hsn_code: string;
  barcode: string;
  purchase_price: number;
}

export interface ProductImportRow {
  sku_code: string;
  name: string;
  metal: MetalType;
  purity: string;
  weight_grams: number;
  type: 'Coin' | 'Bar';
  hsn_code: string;
  description: string;
  active: boolean;
}

export interface QuickAddStockInput {
  /** An existing product, or newProduct to create one. */
  product_id?: string;
  newProduct?: Omit<Product, 'id' | 'created_at' | 'updated_at'>;
  serial_number: string;
  barcode?: string;
  purchase_price: number;
  store_id: string | null;
}

export interface MmtcImportResult {
  imported: number;
  skipped: number;
  failed: number;
  createdProducts: number;
  errors: string[];
}

/** Cloud (Supabase) connection status. Always 'ready' in Local Mode once signed in. */
export type CloudStatus = 'loading' | 'signed_out' | 'no_access' | 'tenant_inactive' | 'load_error' | 'ready';

export interface SyncState {
  pending: number;
  error: string | null;
}

interface StoreContextValue {
  db: DatabaseState;
  isCloudMode: boolean;
  cloudStatus: CloudStatus;
  cloudEmail: string | null;
  syncState: SyncState;
  clearSyncError: () => void;
  waitForSave: () => Promise<boolean>;
  cloudSignIn: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  cloudSignUp: (email: string, password: string) => Promise<{ ok: boolean; error?: string; info?: string }>;
  reloadFromCloud: () => Promise<boolean>;
  currentUser: User | null;
  /** True when the Super Admin (platform owner) is signed in: only the tenant area is shown. */
  isSuperAdmin: boolean;
  superAdminEmail: string | null;
  tenantAdmin: TenantAdminApi;
  /** Shortcut: may the signed-in user do this? */
  allowed: (action: Action) => boolean;
  toasts: ToastMessage[];
  dismissToast: (id: string) => void;
  notify: (type: ToastMessage['type'], message: string) => void;

  // Auth & Users
  loginWithCredentials: (emailOrId: string, pin: string) => { ok: boolean; error?: string };
  switchDemoUser: (userId: string) => void;
  logout: () => void;
  addUser: (input: { name: string; login: string; role: UserRole; pin: string }) => { ok: boolean; error?: string };
  toggleUserActive: (userId: string) => void;
  changeUserRole: (userId: string, role: UserRole) => { ok: boolean; error?: string };

  // Settings & Rates
  updateShopSettings: (patch: Partial<ShopSettings>) => { ok: boolean; error?: string };
  recordMetalRate: (input: {
    metal: MetalType;
    purity: string;
    rate_per_gram: number;
    effective_at: string;
    notes: string;
  }) => { ok: boolean; error?: string };
  getLatestRate: (metal: MetalType) => number;
  resetSampleData: () => void;
  /** Admin: delete bills, stock and the audit log; keep customers, users and settings (see lib/clearData). */
  clearTransactionData: (options: ClearDataOptions) => Promise<{ ok: boolean; error?: string }>;
  restoreBackup: (data: unknown) => { ok: boolean; error?: string };

  // Products & MMTC Import
  saveProduct: (input: Omit<Product, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    ok: boolean;
    error?: string;
    product?: Product;
  };
  toggleProductActive: (productId: string) => void;
  /** Admin / Manager, from the sales bill: add a coin or bar that is missing from stock (optionally with a new product). */
  quickAddStockUnit: (input: QuickAddStockInput) => { ok: boolean; error?: string; stock?: StockItem; product?: Product };
  importProducts: (rows: ProductImportRow[]) => { created: number; updated: number; failed: number };
  importMmtcStock: (
    rows: MmtcImportRowInput[],
    supplierId: string | null,
    purchaseDate: string,
    storeId?: string | null
  ) => MmtcImportResult;

  // Inventory & stores
  adjustStockStatus: (stockId: string, newStatus: StockStatus, notes: string) => { ok: boolean; error?: string };
  saveStore: (input: { id?: string; code: string; name: string; address: string; active: boolean }) => { ok: boolean; error?: string };
  moveStockToStore: (stockIds: string[], toStoreId: string, notes: string) => { ok: boolean; error?: string; moved?: number };

  // Purchase serial number rules
  saveSerialRule: (input: Omit<SerialPrefixRule, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => { ok: boolean; error?: string };
  /** Hands out the next serial numbers for a supplier's rule ([] when no rule matches). */
  reserveSerials: (supplierId: string, count: number) => Promise<{ ok: boolean; serials: string[]; error?: string }>;

  // URD (old gold)
  saveUrdBill: (input: SaveUrdBillInput) => { ok: boolean; error?: string; bill?: UrdBill };
  cancelUrdBill: (billId: string, reason: string) => { ok: boolean; error?: string };

  // Suppliers & Purchases
  saveSupplier: (input: Omit<Supplier, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    ok: boolean;
    error?: string;
    supplier?: Supplier;
  };
  savePurchase: (input: SavePurchaseInput) => { ok: boolean; error?: string; purchase?: Purchase };
  deleteDraftPurchase: (purchaseId: string) => { ok: boolean; error?: string };
  reverseCompletedPurchase: (purchaseId: string, reason: string) => { ok: boolean; error?: string };
  recordPurchasePayment: (purchaseId: string, amount: number, mode: PaymentMode, date: string, notes: string) => {
    ok: boolean;
    error?: string;
  };

  // Customers & Sales
  saveCustomer: (input: Omit<Customer, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    ok: boolean;
    error?: string;
    customer?: Customer;
  };
  createSale: (input: CreateSaleInput) => {
    ok: boolean;
    error?: string;
    sale?: Sale;
    items?: SaleItem[];
    payments?: Payment[];
  };
  recordSalePayment: (saleId: string, amount: number, mode: PaymentMode, date: string, notes: string) => {
    ok: boolean;
    error?: string;
  };
  /** Records a bill photo change in the history (Local Mode; online the database does it). */
  logAttachmentChange: (ownerType: 'sale' | 'purchase', ownerId: string, billNumber: string, summary: string) => void;
  /** Admin only: change a saved sales bill (lines, customer, date, payments). */
  updateSale: (saleId: string, input: SaleEditInput) => { ok: boolean; error?: string; sale?: Sale };
  /** Admin only: change a completed purchase (lines, serials, supplier, payment). */
  updatePurchase: (purchaseId: string, input: SavePurchaseInput) => { ok: boolean; error?: string; purchase?: Purchase };

  // Returns
  processReturn: (input: ProcessReturnInput) => { ok: boolean; error?: string; salesReturn?: SalesReturn };
}

const StoreContext = createContext<StoreContextValue | null>(null);

const sessionAtStart = isCloudMode ? null : readLocalSession();

function initialLocalDb(): DatabaseState {
  if (isCloudMode) return createEmptyDatabase();
  if (sessionAtStart?.kind === 'user') return loadLocalTenantDb(sessionAtStart.tenantId);
  if (sessionAtStart?.kind === 'super') return createEmptyDatabase();
  return loadLocalTenantDb(FIRST_TENANT_ID);
}

export const StoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [db, setDbState] = useState<DatabaseState>(initialLocalDb);
  const dbRef = useRef<DatabaseState>(db);
  // Local Mode: which tenant's browser storage `db` belongs to. Online the database decides the tenant.
  const tenantIdRef = useRef<string | null>(
    isCloudMode ? null : sessionAtStart?.kind === 'user' ? sessionAtStart.tenantId : sessionAtStart?.kind === 'super' ? null : FIRST_TENANT_ID
  );
  const [currentUserId, setCurrentUserId] = useState<string | null>(() =>
    sessionAtStart?.kind === 'user' ? sessionAtStart.userId : null
  );
  const [isSuperAdmin, setIsSuperAdmin] = useState<boolean>(() => !isCloudMode && sessionAtStart?.kind === 'super' && !!localSuperAdmin);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // ---- Cloud (Supabase) state ----
  const [cloudStatus, setCloudStatus] = useState<CloudStatus>(isCloudMode ? 'loading' : 'ready');
  const [cloudEmail, setCloudEmail] = useState<string | null>(null);
  const [cloudTenantId, setCloudTenantId] = useState<string | null>(null);
  const cloudRoleRef = useRef<UserRole | null>(null);
  const [syncState, setSyncState] = useState<SyncState>({ pending: 0, error: null });
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);
  const failCountRef = useRef(0);

  /**
   * Every action updates the in-memory database through this function.
   * In Cloud Mode the exact rows that changed are then saved to Supabase in one
   * database transaction (all-or-nothing). If the database refuses the change
   * (for example the coin was just sold on another counter), the screen is
   * reloaded from the database and the user is told the save did not happen.
   */
  const setDb = useCallback((updater: (prev: DatabaseState) => DatabaseState, edit?: ChangeSet['edit']) => {
    const prev = dbRef.current;
    const next = updater(prev);
    if (next === prev) return;
    dbRef.current = next;
    setDbState(next);
    if (isCloudMode) {
      const changes = diffDatabase(prev, next);
      // Admin bill edit: the database lets only this one bill change.
      if (edit) changes.edit = edit;
      if (!isEmptyChangeSet(changes)) enqueuePush(changes);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replaceDb = (next: DatabaseState) => {
    dbRef.current = next;
    setDbState(next);
  };

  /** Loads the shop's data. Returns false when it could not be loaded (the error is in syncState). */
  const reloadFromCloud = useCallback(async (): Promise<boolean> => {
    if (!supabase || !cloudRoleRef.current) return false;
    try {
      const loaded = await loadCloudDatabase(supabase, cloudRoleRef.current);
      if (pendingRef.current > 0) return true; // a newer save is on its way; the next refresh will catch up
      if (loaded) {
        replaceDb(loaded);
        setCloudStatus((s) => (s === 'loading' ? 'ready' : s));
      } else {
        // The tenant has no settings row: only possible if it was set up by hand.
        replaceDb(createEmptyDatabase());
        setCloudStatus('no_access');
      }
      return true;
    } catch (err) {
      console.error(err);
      setSyncState((s) => ({ ...s, error: `Could not load data from the database: ${(err as Error).message}` }));
      return false;
    }
  }, []);

  const enqueuePush = (changes: ChangeSet) => {
    if (!supabase) return;
    pendingRef.current += 1;
    setSyncState((s) => ({ ...s, pending: pendingRef.current }));
    queueRef.current = queueRef.current.then(async () => {
      try {
        await pushChanges(supabase!, changes);
      } catch (err) {
        console.error('Save failed', err);
        failCountRef.current += 1;
        setSyncState((s) => ({
          ...s,
          error: `The last change was NOT saved. ${(err as Error).message} The screen has been refreshed with the latest saved data.`,
        }));
        pendingRef.current = 0; // everything queued after a failure is based on stale data
        await reloadFromCloud();
      } finally {
        pendingRef.current = Math.max(0, pendingRef.current - 1);
        setSyncState((s) => ({ ...s, pending: pendingRef.current }));
      }
    });
  };

  /** Resolves true once everything queued so far is saved (always true in Local Mode). */
  const waitForSave = async (): Promise<boolean> => {
    const before = failCountRef.current;
    await queueRef.current;
    return failCountRef.current === before;
  };

  const clearSyncError = () => setSyncState((s) => ({ ...s, error: null }));

  // Sign-in session tracking (Cloud Mode): the database says who the login is (whoami).
  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;
    // The login this screen was set up for. Supabase sends SIGNED_IN again when the
    // browser tab or window gets focus back; for the same login that must not tear
    // the screen down (it would wipe a half-filled bill).
    let appliedEmail: string | null | undefined;
    const apply = async (email: string | null) => {
      if (cancelled) return;
      if (email === appliedEmail) return;
      appliedEmail = email;
      setCloudEmail(email);
      setIsSuperAdmin(false);
      setCurrentUserId(null);
      setCloudTenantId(null);
      cloudRoleRef.current = null;
      if (!email) {
        replaceDb(createEmptyDatabase());
        setCloudStatus('signed_out');
        return;
      }
      setCloudStatus('loading');
      try {
        const me = await whoAmI(supabase!);
        if (cancelled) return;
        if (me.super_admin) {
          replaceDb(createEmptyDatabase());
          setIsSuperAdmin(true);
          setCloudStatus('ready');
          return;
        }
        if (!me.user_id || !me.role || !me.tenant_id) {
          replaceDb(createEmptyDatabase());
          setCloudStatus('no_access');
          return;
        }
        if (!me.tenant_active) {
          replaceDb(createEmptyDatabase());
          setCloudStatus('tenant_inactive');
          return;
        }
        cloudRoleRef.current = me.role;
        setCloudTenantId(me.tenant_id);
        const loaded = await reloadFromCloud();
        if (cancelled) return;
        if (!loaded) {
          // Signed in, but the shop's data could not be loaded: say so instead of showing the login form again.
          appliedEmail = undefined;
          setCloudStatus('load_error');
          return;
        }
        setCurrentUserId(me.user_id);
        setCloudStatus('ready');
      } catch (err) {
        console.error(err);
        appliedEmail = undefined; // let the next sign-in event try again
        setSyncState((s) => ({ ...s, error: `Could not check your login: ${(err as Error).message}` }));
        setCloudStatus('no_access');
      }
    };
    supabase.auth.getSession().then(({ data }) => apply(data.session?.user.email ?? null));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') apply(session?.user.email ?? null);
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [reloadFromCloud]);

  // Live updates: another counter of the same shop saved something -> refresh (debounced).
  useEffect(() => {
    if (!supabase || cloudStatus !== 'ready' || !cloudTenantId || !cloudRoleRef.current) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (pendingRef.current === 0) reloadFromCloud();
        else schedule();
      }, 600);
    };
    const unsubscribe = subscribeToTenant(supabase, cloudTenantId, cloudRoleRef.current, schedule);
    // Safety net if the live connection drops: refresh on focus and every 5 minutes.
    const refresh = () => {
      if (pendingRef.current === 0 && document.visibilityState === 'visible') reloadFromCloud();
    };
    window.addEventListener('focus', refresh);
    const interval = window.setInterval(refresh, 300_000);
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.clearInterval(interval);
    };
  }, [cloudStatus, cloudTenantId, reloadFromCloud]);

  /** loginId is an email, or a username (signed in through its hidden login address). */
  const cloudSignIn = async (loginId: string, password: string) => {
    if (!supabase) return { ok: false, error: 'Cloud database is not configured.' };
    const { error } = await supabase.auth.signInWithPassword({ email: loginIdToEmail(loginId), password });
    if (error) {
      if (/not confirmed/i.test(error.message)) {
        return { ok: false, error: 'This login is not set up yet. Choose "First time here? Set your password" below.' };
      }
      if (/invalid login credentials/i.test(error.message)) {
        return {
          ok: false,
          error: 'Wrong username / email or password. First time here? Choose "Set your password" below.',
        };
      }
      return { ok: false, error: error.message };
    }
    return { ok: true };
  };

  /**
   * First time: a person whose email the Admin added sets a password and is signed in
   * straight away. No confirmation email: the jwms-set-password Edge Function creates
   * the login already confirmed, only for emails listed as active users of an active shop.
   */
  const cloudSignUp = async (loginId: string, password: string) => {
    if (!supabase) return { ok: false, error: 'Cloud database is not configured.' };
    if (password.length < 8) return { ok: false, error: 'Password must be at least 8 characters.' };
    const { error } = await supabase.functions.invoke('jwms-set-password', {
      body: { email: loginIdToEmail(loginId), password },
    });
    if (error) {
      let message = 'Could not set the password. Please try again.';
      const context = (error as { context?: Response }).context;
      if (context && typeof context.json === 'function') {
        try {
          const body = (await context.json()) as { error?: string };
          if (body?.error) message = body.error;
        } catch {
          // keep the general message
        }
      } else if (/failed to send|fetch|not found/i.test(error.message)) {
        message = 'Password set-up is not installed on the server yet (Edge Function jwms-set-password). Please contact your Admin.';
      }
      return { ok: false, error: message };
    }
    return cloudSignIn(loginId, password);
  };

  // Local Mode: keep this tenant's data in the browser.
  useEffect(() => {
    if (isCloudMode || !tenantIdRef.current) return;
    try {
      saveLocalTenantDb(tenantIdRef.current, db);
    } catch (err) {
      console.error('Failed to persist local DB:', err);
    }
  }, [db]);

  useEffect(() => {
    if (isCloudMode) return;
    if (isSuperAdmin) writeLocalSession({ kind: 'super' });
    else if (currentUserId && tenantIdRef.current) writeLocalSession({ kind: 'user', tenantId: tenantIdRef.current, userId: currentUserId });
    else writeLocalSession(null);
  }, [currentUserId, isSuperAdmin]);

  const currentUser = useMemo(() => {
    if (!currentUserId) return null;
    return db.users.find((u) => u.id === currentUserId && u.active) || null;
  }, [db.users, currentUserId]);

  const role = currentUser?.role ?? null;
  const allowed = (action: Action) => can(role, action);
  const denied = (what: string) => ({ ok: false as const, error: `Your role (${role ? ROLE_LABELS[role] : 'none'}) cannot ${what}.` });

  const notify = (type: ToastMessage['type'], message: string) => {
    const id = createId('toast');
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const actorName = currentUser?.name || 'System';
  /** One history row for a bill (who / when are stamped again by the database online). */
  const auditRow = (
    entity_type: 'sale' | 'purchase' | 'urd',
    entity_id: string,
    entity_number: string,
    action: 'create' | 'edit' | 'delete' | 'cancel' | 'reverse' | 'payment',
    summary: string
  ) => makeAuditLog({ entity_type, entity_id, entity_number, action, summary, user_name: actorName });

  const getLatestRate = (metal: MetalType): number => {
    const matching = db.metal_rates
      .filter((r) => r.metal === metal)
      .sort((a, b) => new Date(b.effective_at).getTime() - new Date(a.effective_at).getTime());
    return matching[0]?.rate_per_gram || (metal === 'Gold' ? 7900 : 98);
  };

  /** Local Mode sign-in: email + PIN, looked up in every tenant (and the Super Admin from .env.local). */
  const loginWithCredentials = (emailOrId: string, pin: string) => {
    const q = emailOrId.trim().toLowerCase();
    if (localSuperAdmin && q === localSuperAdmin.email && pin.trim() === localSuperAdmin.pin) {
      tenantIdRef.current = null;
      replaceDb(createEmptyDatabase());
      setCurrentUserId(null);
      setIsSuperAdmin(true);
      notify('success', 'Signed in as Super Admin');
      return { ok: true };
    }
    const found = findLocalLogin(loginIdToEmail(q), pin);
    if (!found) {
      return { ok: false, error: 'Invalid username / email or PIN. Please check and try again.' };
    }
    const tenantDb = loadLocalTenantDb(found.tenantId);
    tenantIdRef.current = found.tenantId;
    replaceDb(tenantDb);
    setIsSuperAdmin(false);
    setCurrentUserId(found.userId);
    const user = tenantDb.users.find((u) => u.id === found.userId)!;
    notify('success', `Signed in as ${user.name} (${ROLE_LABELS[user.role]})`);
    return { ok: true };
  };

  const switchDemoUser = (userId: string) => {
    const user = db.users.find((u) => u.id === userId && u.active);
    if (user) {
      setCurrentUserId(user.id);
      notify('info', `Switched account to ${user.name} (${ROLE_LABELS[user.role]})`);
    }
  };

  const logout = () => {
    setCurrentUserId(null);
    setIsSuperAdmin(false);
    if (supabase) {
      supabase.auth.signOut();
    } else if (!tenantIdRef.current) {
      // Local Mode, after the Super Admin signs out: show the first tenant's sample logins again.
      tenantIdRef.current = FIRST_TENANT_ID;
      replaceDb(loadLocalTenantDb(FIRST_TENANT_ID));
    }
  };

  const tenantAdmin: TenantAdminApi = {
    listTenants: async () => {
      if (supabase) return saListTenants(supabase);
      return listLocalTenants().map((t) => ({ ...t, admins: localTenantAdmins(t.id) }));
    },
    saveTenant: async (t) => {
      try {
        if (supabase) {
          await saSaveTenant(supabase, t);
          return { ok: true };
        }
        return saveLocalTenant(t);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
    addTenantAdmin: async (tenantId, name, email, pin) => {
      try {
        if (supabase) {
          await saAddTenantAdmin(supabase, tenantId, name.trim(), email.trim().toLowerCase());
          return { ok: true };
        }
        return addLocalTenantAdmin(tenantId, name, email, pin);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };

  /** input.login is the user's email, or a username (no "@") for users without an email. */
  const addUser = (input: { name: string; login: string; role: UserRole; pin: string }) => {
    if (!allowed('users.manage')) return denied('manage users');
    if (input.role === 'admin' && !allowed('users.manageAdmins')) {
      return { ok: false, error: 'Only an Admin can create another Admin.' };
    }
    const login = input.login.trim().toLowerCase();
    if (!input.name.trim() || !login || (!isCloudMode && input.pin.trim().length < 4)) {
      return {
        ok: false,
        error: isCloudMode
          ? 'Name and a username or email are required.'
          : 'Name, a username or email, and at least a 4-digit PIN are required.',
      };
    }
    const isEmail = login.includes('@');
    if (isEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(login)) return { ok: false, error: 'Enter a valid email.' };
    if (isEmail && isUsernameEmail(login)) return { ok: false, error: 'This email cannot be used for a shop user.' };
    if (!isEmail) {
      const err = usernameError(login);
      if (err) return { ok: false, error: err };
    }
    const username = isEmail ? undefined : normalizeUsername(login);
    const email = isEmail ? login : usernameToEmail(login);
    const what = isEmail ? 'email' : 'username';
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      return { ok: false, error: `A user with this ${what} already exists.` };
    }
    // Local Mode: logins are looked up across every shop in this browser, so they must be unique there too.
    // (Cloud Mode: the database refuses a username or email already used in any shop.)
    if (!isCloudMode && (localSuperAdmin?.email === email || emailUsedLocally(email))) {
      return { ok: false, error: `This ${what} is already used by another login.` };
    }
    const now = new Date().toISOString();
    const newUser: User = {
      id: createId('usr'),
      name: input.name.trim(),
      email,
      ...(username ? { username } : {}),
      role: input.role,
      pin: input.pin.trim(),
      active: true,
      created_at: now,
      updated_at: now,
    };
    setDb((prev) => ({ ...prev, users: [...prev.users, newUser] }));
    notify('success', `Added ${newUser.name} (${ROLE_LABELS[newUser.role]})`);
    return { ok: true };
  };

  const toggleUserActive = (userId: string) => {
    if (!allowed('users.manage') || !currentUser) {
      notify('error', 'Your role cannot change user status.');
      return;
    }
    if (userId === currentUser.id) {
      notify('error', 'You cannot deactivate your own active account.');
      return;
    }
    const target = db.users.find((u) => u.id === userId);
    if (target?.role === 'admin' && !allowed('users.manageAdmins')) {
      notify('error', 'Only an Admin can change an Admin account.');
      return;
    }
    setDb((prev) => ({
      ...prev,
      users: prev.users.map((u) =>
        u.id === userId ? { ...u, active: !u.active, updated_at: new Date().toISOString() } : u
      ),
    }));
  };

  const changeUserRole = (userId: string, newRole: UserRole) => {
    if (!allowed('users.manage') || !currentUser) return denied('manage users');
    if (userId === currentUser.id) return { ok: false, error: 'You cannot change your own role.' };
    const target = db.users.find((u) => u.id === userId);
    if (!target) return { ok: false, error: 'User not found.' };
    if ((target.role === 'admin' || newRole === 'admin') && !allowed('users.manageAdmins')) {
      return { ok: false, error: 'Only an Admin can give or remove the Admin role.' };
    }
    setDb((prev) => ({
      ...prev,
      users: prev.users.map((u) => (u.id === userId ? { ...u, role: newRole, updated_at: new Date().toISOString() } : u)),
    }));
    notify('success', `${target.name} is now ${ROLE_LABELS[newRole]}.`);
    return { ok: true };
  };

  const updateShopSettings = (patch: Partial<ShopSettings>) => {
    if (!allowed('settings.edit')) {
      return { ok: false, error: 'Only an Admin can change application settings.' };
    }
    setDb((prev) => ({
      ...prev,
      shop_settings: {
        ...prev.shop_settings,
        ...patch,
        updated_at: new Date().toISOString(),
      },
    }));
    notify('success', 'Shop settings saved.');
    return { ok: true };
  };


  const recordMetalRate = (input: {
    metal: MetalType;
    purity: string;
    rate_per_gram: number;
    effective_at: string;
    notes: string;
  }) => {
    if (!allowed('rates.edit')) return denied('update metal rates');
    if (input.rate_per_gram <= 0) {
      return { ok: false, error: 'Rate per gram must be greater than zero.' };
    }
    const now = new Date().toISOString();
    const entry: MetalRate = {
      id: createId('rate'),
      metal: input.metal,
      purity: input.purity.trim() || '999.9',
      rate_per_gram: round2(input.rate_per_gram),
      effective_at: input.effective_at || now,
      updated_by: actorName,
      notes: input.notes.trim(),
      created_at: now,
    };
    setDb((prev) => ({
      ...prev,
      metal_rates: [entry, ...prev.metal_rates],
    }));
    notify('success', `Updated ${entry.metal} (${entry.purity}) rate to ₹${entry.rate_per_gram}/gm`);
    return { ok: true };
  };

  /**
   * Replaces all business data with the given dataset (sample data, or a backup file). Owner only.
   * Item photos are replaced too: old photos are removed, and photos from a backup file are restored.
   */
  const loadDataset = (dataset: DatabaseState, label: string, backupPhotos: unknown = []) => {
    const photos = Array.isArray(backupPhotos) ? backupPhotos.filter(isValidBackupPhoto) : [];
    const restorePhotos = async () => {
      try {
        if (photos.length) {
          const n = await photoBackend.restore(photos);
          if (n < photos.length) notify('error', `${photos.length - n} item photo(s) from the backup could not be restored.`);
        }
      } catch (err) {
        notify('error', `Item photos were not restored: ${(err as Error).message}`);
      } finally {
        announcePhotosChanged();
      }
    };
    if (!allowed('data.replace') || !currentUser) {
      notify('error', 'Only an Admin can replace shop data.');
      return;
    }
    if (supabase) {
      const keepUsers = dbRef.current.users;
      (async () => {
        await queueRef.current;
        const { error } = await supabase.rpc('jwms_reset_business_data');
        if (error) {
          notify('error', `Could not clear old data: ${error.message}`);
          return;
        }
        replaceDb({ ...createEmptyDatabase(), users: keepUsers });
        setDb(() => ({ ...dataset, users: keepUsers }));
        notify('info', `${label} loaded.`);
        // Photos are linked to products / stock units, so save those first.
        const before = failCountRef.current;
        await queueRef.current;
        if (failCountRef.current === before) await restorePhotos();
        else announcePhotosChanged();
      })();
      return;
    }
    setDb(() => dataset);
    // Local Mode: photos live in this browser's IndexedDB; old ones belong to the replaced data.
    photoBackend
      .clearAll()
      .catch((err) => console.warn('Could not clear old photos', err))
      .then(restorePhotos);
    if (!dataset.users.some((u) => u.id === currentUser.id)) setCurrentUserId(dataset.users.find((u) => u.role === 'admin')?.id ?? null);
    notify('info', `${label} loaded.`);
  };

  const resetSampleData = () => loadDataset(createSeedDatabase(), 'Sample bullion data');

  const clearTransactionData = async (o: ClearDataOptions): Promise<{ ok: boolean; error?: string }> => {
    if (!allowed('data.replace') || !currentUser) return { ok: false, error: 'Only an Admin can clear shop data.' };
    const before = dbRef.current;
    if (supabase) {
      await queueRef.current; // let pending saves finish first
      const { error } = await supabase.rpc('jwms_clear_transactions', {
        p_clear_suppliers: o.clearSuppliers,
        p_clear_products: o.clearProducts,
        p_clear_rates: o.clearRates,
        p_restart_numbers: o.restartNumbers,
      });
      if (error) {
        const msg = /jwms_clear_transactions/i.test(error.message) && /not find|does not exist/i.test(error.message)
          ? 'Clearing data is not set up in the database yet. Run supabase/schema.sql again in Supabase.'
          : error.message;
        return { ok: false, error: `Could not clear data: ${msg}` };
      }
      await reloadFromCloud();
    } else {
      setDb((prev) => clearTransactions(prev, o));
      // Local Mode: photos and bill attachments live in this browser's IndexedDB.
      try {
        for (const s of before.stock_items) await photoBackend.remove('stock_item', s.id);
        if (o.clearProducts) for (const p of before.products) await photoBackend.remove('product', p.id);
        for (const s of before.sales) await attachmentBackend.remove('sale', s.id);
        for (const p of before.purchases) await attachmentBackend.remove('purchase', p.id);
      } catch (err) {
        console.warn('Some photos could not be removed', err);
      }
    }
    announcePhotosChanged();
    notify('success', 'Bills, stock and logs cleared. Customers and users are kept.');
    return { ok: true };
  };

  const restoreBackup = (raw: unknown): { ok: boolean; error?: string } => {
    const data = raw as DatabaseState;
    if (!data || typeof data !== 'object' || !data.shop_settings || !Array.isArray(data.products) || !Array.isArray(data.stock_items)) {
      return { ok: false, error: 'This file is not a Sirija Jewellers backup.' };
    }
    // Photos travel in the backup file next to the tables, but are stored separately.
    const { item_photos: _photos, ...tables } = data as DatabaseState & { item_photos?: unknown };
    // Older backups: roles, stores, URD tables and payment modes are brought up to date.
    const merged = upgradeDatabase(tables as DatabaseState);
    loadDataset(merged, 'Backup', (raw as { item_photos?: unknown }).item_photos);
    return { ok: true };
  };

  const quickAddStockUnit = (input: QuickAddStockInput) => {
    if (!allowed('stock.quickAdd')) {
      return { ok: false, error: 'Your role cannot add a missing item to stock. Ask a Manager, or add it through a purchase.' };
    }
    const serial = input.serial_number.trim();
    if (!serial) return { ok: false, error: 'Enter the certificate / serial number.' };
    if (db.stock_items.some((s) => s.serial_number.trim().toUpperCase() === serial.toUpperCase())) {
      return { ok: false, error: `Serial "${serial}" is already in stock. Search for it in the item list.` };
    }
    if (!Number.isFinite(input.purchase_price) || input.purchase_price < 0) {
      return { ok: false, error: 'Purchase cost cannot be negative.' };
    }
    const now = new Date().toISOString();
    let product: Product | undefined;
    let newProduct: Product | null = null;
    if (input.newProduct) {
      const p = input.newProduct;
      const sku = p.sku_code.trim().toUpperCase();
      if (!sku || !p.name.trim()) return { ok: false, error: 'SKU Code and Product Name are required.' };
      if (!(p.weight_grams > 0)) return { ok: false, error: 'Weight in grams must be greater than 0.' };
      if (db.products.some((x) => x.sku_code.toUpperCase() === sku)) {
        return { ok: false, error: `SKU Code "${sku}" already exists. Pick it from the product list instead.` };
      }
      newProduct = {
        id: createId('prod'), sku_code: sku, name: p.name.trim(), metal: p.metal, purity: p.purity.trim() || '999.9',
        weight_grams: Number(p.weight_grams), type: p.type,
        hsn_code: p.hsn_code.trim() || (p.metal === 'Gold' ? '71141910' : '71141110'),
        description: p.description.trim(), active: true, created_at: now, updated_at: now,
      };
      product = newProduct;
    } else {
      product = db.products.find((p) => p.id === input.product_id);
      if (!product) return { ok: false, error: 'Choose the product.' };
    }
    const stock: StockItem = {
      id: `STK-${db.next_stock_seq}`,
      product_id: product.id,
      serial_number: serial,
      barcode: (input.barcode || '').trim(),
      purchase_id: null,
      purchase_date: todayISO(),
      supplier_id: null,
      purchase_price: round2(input.purchase_price || 0),
      status: 'Available',
      sale_id: null,
      sale_item_id: null,
      store_id: input.store_id || defaultStoreId(),
      notes: `Added from the sales bill by ${actorName}`,
      created_at: now,
      updated_at: now,
    };
    const movement: StockMovement = {
      id: createId('mov'), stock_item_id: stock.id, product_id: product.id, serial_number: serial,
      movement_type: 'IMPORT', reference_type: 'IMPORT', reference_id: stock.id, reference_number: 'QUICK-ADD',
      previous_status: null, new_status: 'Available', notes: `Missing item added while billing by ${actorName}`,
      created_by: actorName, created_at: now,
    };
    setDb((prev) => ({
      ...prev,
      products: newProduct ? [newProduct, ...prev.products] : prev.products,
      stock_items: [stock, ...prev.stock_items],
      stock_movements: [movement, ...prev.stock_movements],
      next_stock_seq: Math.max(prev.next_stock_seq, db.next_stock_seq) + 1,
    }));
    notify('success', `Added ${product.name} (${serial}) to stock`);
    return { ok: true, stock, product };
  };

  const saveProduct = (input: Omit<Product, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    const sku = input.sku_code.trim().toUpperCase();
    const name = input.name.trim();
    if (!sku || !name) {
      return { ok: false, error: 'SKU Code and Product Name are required.' };
    }
    if (!Number.isFinite(input.weight_grams) || input.weight_grams <= 0) {
      return { ok: false, error: 'Weight in grams must be greater than 0.' };
    }
    const duplicate = db.products.find(
      (p) => p.sku_code.toUpperCase() === sku && p.id !== input.id
    );
    if (duplicate) {
      return { ok: false, error: `SKU Code "${sku}" already exists.` };
    }
    const now = new Date().toISOString();
    let saved: Product;
    if (input.id) {
      const existing = db.products.find((p) => p.id === input.id);
      if (!existing) return { ok: false, error: 'Product not found.' };
      saved = {
        ...existing,
        ...input,
        sku_code: sku,
        name,
        hsn_code: input.hsn_code.trim() || '71141910',
        updated_at: now,
      };
      setDb((prev) => ({
        ...prev,
        products: prev.products.map((p) => (p.id === saved.id ? saved : p)),
      }));
      notify('success', `Updated product ${saved.sku_code}`);
    } else {
      saved = {
        id: createId('prod'),
        sku_code: sku,
        name,
        metal: input.metal,
        purity: input.purity.trim() || '999.9',
        weight_grams: Number(input.weight_grams),
        type: input.type,
        hsn_code: input.hsn_code.trim() || (input.metal === 'Gold' ? '71141910' : '71141110'),
        description: input.description.trim(),
        active: input.active,
        created_at: now,
        updated_at: now,
      };
      setDb((prev) => ({ ...prev, products: [saved, ...prev.products] }));
      notify('success', `Added product ${saved.name}`);
    }
    return { ok: true, product: saved };
  };

  const toggleProductActive = (productId: string) => {
    setDb((prev) => ({
      ...prev,
      products: prev.products.map((p) =>
        p.id === productId ? { ...p, active: !p.active, updated_at: new Date().toISOString() } : p
      ),
    }));
  };

  /** Creates new SKUs and updates existing ones (matched by SKU code). Never touches stock. */
  const importProducts = (rows: ProductImportRow[]) => {
    const now = new Date().toISOString();
    const bySku = new Map(db.products.map((p) => [p.sku_code.toUpperCase(), p]));
    const updates = new Map<string, Product>();
    const created: Product[] = [];
    let failed = 0;
    for (const r of rows) {
      const sku = r.sku_code.trim().toUpperCase();
      if (!sku || !r.name.trim() || !(r.weight_grams > 0)) {
        failed++;
        continue;
      }
      const existing = bySku.get(sku);
      const fields = {
        sku_code: sku,
        name: r.name.trim(),
        metal: r.metal,
        purity: r.purity.trim() || '999.9',
        weight_grams: Number(r.weight_grams),
        type: r.type,
        hsn_code: r.hsn_code.trim(),
        description: r.description.trim(),
        active: r.active,
      };
      if (existing) {
        const hasStock = db.stock_items.some((s) => s.product_id === existing.id);
        // Weight / metal of a product that already has stock must not change (bills use them).
        const safe = hasStock ? { ...fields, weight_grams: existing.weight_grams, metal: existing.metal } : fields;
        const next = { ...existing, ...safe, updated_at: now };
        updates.set(existing.id, next);
        bySku.set(sku, next);
      } else {
        const p: Product = { id: createId('prod'), ...fields, created_at: now, updated_at: now };
        created.push(p);
        bySku.set(sku, p);
      }
    }
    if (created.length || updates.size) {
      setDb((prev) => ({
        ...prev,
        products: [...created, ...prev.products.map((p) => updates.get(p.id) || p)],
      }));
    }
    notify(
      created.length || updates.size ? 'success' : 'error',
      `Products imported: ${created.length} new, ${updates.size} updated${failed ? `, ${failed} failed` : ''}.`
    );
    return { created: created.length, updated: updates.size, failed };
  };

  const importMmtcStock = (
    rows: MmtcImportRowInput[],
    supplierId: string | null,
    purchaseDate: string,
    storeId: string | null = null
  ): MmtcImportResult => {
    const now = new Date().toISOString();
    const receivingStore = storeId || defaultStoreId();
    const batchId = createId('imp');
    const batchRef = `IMP-${todayISO().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

    const productsBySku = new Map<string, Product>();
    db.products.forEach((p) => productsBySku.set(p.sku_code.toUpperCase(), p));

    const existingSerials = new Set<string>(
      db.stock_items.map((s) => s.serial_number.trim().toUpperCase())
    );

    const newProducts: Product[] = [];
    const newStockItems: StockItem[] = [];
    const newMovements: StockMovement[] = [];
    let stockSeq = db.next_stock_seq;

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    const errors: string[] = [];


    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx];
      const sku = (r.sku_code || '').trim().toUpperCase();
      const serial = (r.serial_number || '').trim();
      const serialKey = serial.toUpperCase();

      if (!sku || !serial || !r.product_name?.trim() || !(r.weight_grams > 0)) {
        failed++;
        errors.push(`Row ${idx + 1}: Missing required SKU, Product Name, Weight, or Serial No.`);
        continue;
      }

      if (existingSerials.has(serialKey)) {
        skipped++;
        continue;
      }

      let product = productsBySku.get(sku);
      if (!product) {
        product = {
          id: createId('prod'),
          sku_code: sku,
          name: r.product_name.trim(),
          metal: r.metal === 'Silver' ? 'Silver' : 'Gold',
          purity: (r.purity || '999.9').toString().trim(),
          weight_grams: Number(r.weight_grams),
          type: r.type === 'Bar' ? 'Bar' : 'Coin',
          hsn_code: (r.hsn_code || (r.metal === 'Silver' ? '71141110' : '71141910')).toString().trim(),
          description: `Imported via MMTC stock sheet (${sku})`,
          active: true,
          created_at: now,
          updated_at: now,
        };
        productsBySku.set(sku, product);
        newProducts.push(product);
      }

      // The cost is taken exactly as given in the sheet; a blank cost is stored as 0 (never guessed from the rate).
      const unitCost = Number.isFinite(r.purchase_price) && r.purchase_price > 0 ? round2(r.purchase_price) : 0;

      const stockId = `STK-${stockSeq++}`;
      const stockItem: StockItem = {
        id: stockId,
        product_id: product.id,
        serial_number: serial,
        barcode: (r.barcode || '').toString().trim(),
        purchase_id: null,
        purchase_date: purchaseDate || todayISO(),
        supplier_id: supplierId,
        purchase_price: unitCost,
        status: 'Available',
        sale_id: null,
        sale_item_id: null,
        store_id: receivingStore,
        notes: `Imported via ${batchRef}`,
        created_at: now,
        updated_at: now,
      };

      existingSerials.add(serialKey);
      newStockItems.push(stockItem);
      newMovements.push({
        id: createId('mov'),
        stock_item_id: stockId,
        product_id: product.id,
        serial_number: serial,
        movement_type: 'IMPORT',
        reference_type: 'IMPORT',
        reference_id: batchId,
        reference_number: batchRef,
        previous_status: null,
        new_status: 'Available',
        notes: `MMTC Excel stock import (${sku})`,
        created_by: actorName,
        created_at: now,
      });
      imported++;
    }

    if (newProducts.length > 0 || newStockItems.length > 0) {
      setDb((prev) => ({
        ...prev,
        products: [...newProducts, ...prev.products],
        stock_items: [...newStockItems, ...prev.stock_items],
        stock_movements: [...newMovements, ...prev.stock_movements],
        next_stock_seq: stockSeq,
      }));
    }

    if (imported > 0) {
      notify(
        'success',
        `Imported ${imported} stock unit${imported === 1 ? '' : 's'}${skipped > 0 ? `, skipped ${skipped} duplicates` : ''}.`
      );
    } else if (skipped > 0) {
      notify('info', `No new stock imported — ${skipped} duplicate serial(s) skipped.`);
    } else {
      notify('error', 'Import failed. Please review row errors.');
    }

    return {
      imported,
      skipped,
      failed,
      createdProducts: newProducts.length,
      errors,
    };
  };

  const adjustStockStatus = (stockId: string, newStatus: StockStatus, notes: string) => {
    if (!allowed('stock.adjust')) {
      return { ok: false, error: 'Only an Admin or Manager can manually adjust stock status.' };
    }
    const item = db.stock_items.find((s) => s.id === stockId);
    if (!item) return { ok: false, error: 'Stock item not found.' };
    if (item.status === 'Sold') {
      return {
        ok: false,
        error: 'Sold stock cannot be manually restored. Process a confirmed Sales Return instead.',
      };
    }
    if (item.status === newStatus) {
      return { ok: false, error: `Item is already marked as ${newStatus}.` };
    }
    const now = new Date().toISOString();
    const mov: StockMovement = {
      id: createId('mov'),
      stock_item_id: item.id,
      product_id: item.product_id,
      serial_number: item.serial_number,
      movement_type: 'ADJUSTMENT',
      reference_type: 'ADJUSTMENT',
      reference_id: createId('adj'),
      reference_number: `ADJ-${todayISO().replace(/-/g, '')}`,
      previous_status: item.status,
      new_status: newStatus,
      notes: notes.trim() || `Manual status update to ${newStatus}`,
      created_by: actorName,
      created_at: now,
    };

    setDb((prev) => ({
      ...prev,
      stock_items: prev.stock_items.map((s) =>
        s.id === stockId ? { ...s, status: newStatus, notes: notes.trim() || s.notes, updated_at: now } : s
      ),
      stock_movements: [mov, ...prev.stock_movements],
    }));
    notify('success', `Updated ${item.serial_number} to ${newStatus}.`);
    return { ok: true };
  };

  const saveSupplier = (input: Omit<Supplier, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    if (!input.name.trim()) {
      return { ok: false, error: 'Supplier name is required.' };
    }
    const now = new Date().toISOString();
    let saved: Supplier;
    if (input.id) {
      const existing = db.suppliers.find((s) => s.id === input.id);
      if (!existing) return { ok: false, error: 'Supplier not found.' };
      saved = {
        ...existing,
        ...input,
        name: input.name.trim(),
        updated_at: now,
      };
      setDb((prev) => ({
        ...prev,
        suppliers: prev.suppliers.map((s) => (s.id === saved.id ? saved : s)),
      }));
      notify('success', `Updated supplier ${saved.name}`);
    } else {
      saved = {
        id: createId('sup'),
        name: input.name.trim(),
        contact_number: input.contact_number.trim(),
        address: input.address.trim(),
        gstin: input.gstin.trim().toUpperCase(),
        supplier_type: input.supplier_type,
        created_at: now,
        updated_at: now,
      };
      setDb((prev) => ({ ...prev, suppliers: [saved, ...prev.suppliers] }));
      notify('success', `Added supplier ${saved.name}`);
    }
    return { ok: true, supplier: saved };
  };

  const savePurchase = (input: SavePurchaseInput) => {
    if (!allowed('purchase.create')) return denied('create purchase bills');
    const receivingStore = input.store_id || defaultStoreId();
    if (input.confirmImmediately && receivingStore && !db.stores.some((st) => st.id === receivingStore && st.active)) {
      return { ok: false, error: 'Choose an active store to receive the stock into.' };
    }
    const supplier = db.suppliers.find((s) => s.id === input.supplier_id);
    if (!supplier) return { ok: false, error: 'Please select a valid supplier.' };
    if (!input.supplier_invoice_number.trim()) {
      return { ok: false, error: 'Supplier invoice number is required.' };
    }
    if (!input.items.length) {
      return { ok: false, error: 'Add at least one product line to the purchase.' };
    }

    const existingPurchase = input.id ? db.purchases.find((p) => p.id === input.id) : undefined;
    if (existingPurchase && existingPurchase.status !== 'draft') {
      return {
        ok: false,
        error: 'Completed or reversed purchases cannot be edited directly. Use Reversal instead.',
      };
    }

    const now = new Date().toISOString();
    const purchaseId = existingPurchase?.id || createId('pur');
    const purchaseNumber =
      existingPurchase?.purchase_number ||
      `PUR-${new Date().getFullYear()}-${String(db.next_purchase_seq).padStart(3, '0')}`;

    const existingSerials = new Set(db.stock_items.map((s) => s.serial_number.trim().toUpperCase()));
    const batchSerials = new Set<string>();

    let subtotal = 0;
    let discountTotal = 0;
    let taxableTotal = 0;
    const builtItems: PurchaseItem[] = [];
    const newStockItems: StockItem[] = [];
    const newMovements: StockMovement[] = [];
    let stockSeq = db.next_stock_seq;

    for (let i = 0; i < input.items.length; i++) {
      const line = input.items[i];
      const product = db.products.find((p) => p.id === line.product_id);
      if (!product) return { ok: false, error: `Line ${i + 1}: Select a valid product.` };
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
        return { ok: false, error: `Line ${i + 1}: Quantity must be a whole number >= 1.` };
      }
      if (line.rate_per_gram <= 0) {
        return { ok: false, error: `Line ${i + 1}: Rate per gram must be greater than 0.` };
      }

      const grossLine = round2(
        line.quantity * (product.weight_grams * line.rate_per_gram + (line.making_charges || 0))
      );
      const lineDiscount = Math.max(0, round2(line.discount || 0));
      const lineTaxable = Math.max(0, round2(grossLine - lineDiscount));
      const lineGst = round2((lineTaxable * line.gst_rate) / 100);
      const lineTotal = round2(lineTaxable + lineGst);
      // Actual unit purchase cost (taxable cost per physical coin/bar — matches GST-exclusive gross margin basis)
      const unitCost = round2(lineTaxable / line.quantity);

      subtotal = round2(subtotal + grossLine);
      discountTotal = round2(discountTotal + lineDiscount);
      taxableTotal = round2(taxableTotal + lineTaxable);

      const cleanedSerials = line.serial_numbers
        .map((s) => s.trim())
        .filter(Boolean);

      if (input.confirmImmediately) {
        if (cleanedSerials.length !== line.quantity) {
          return {
            ok: false,
            error: `Line ${i + 1} (${product.name}): Provide ${line.quantity} serial/certificate number(s) to confirm purchase (currently ${cleanedSerials.length}).`,
          };
        }
        for (const sn of cleanedSerials) {
          const snKey = sn.toUpperCase();
          if (existingSerials.has(snKey) || batchSerials.has(snKey)) {
            return {
              ok: false,
              error: `Duplicate certificate/serial number detected: "${sn}". Every physical unit must have a unique serial number.`,
            };
          }
          batchSerials.add(snKey);
        }
      }

      builtItems.push({
        id: createId('pi'),
        purchase_id: purchaseId,
        product_id: product.id,
        quantity: line.quantity,
        weight_grams: product.weight_grams,
        rate_per_gram: round2(line.rate_per_gram),
        making_charges: round2(line.making_charges || 0),
        discount: lineDiscount,
        taxable_amount: lineTaxable,
        gst_rate: line.gst_rate,
        gst_amount: lineGst,
        total_amount: lineTotal,
        unit_cost: unitCost,
        serial_numbers: cleanedSerials,
        created_at: now,
      });

      if (input.confirmImmediately) {
        for (const sn of cleanedSerials) {
          const stockId = `STK-${stockSeq++}`;
          newStockItems.push({
            id: stockId,
            product_id: product.id,
            serial_number: sn,
            barcode: '',
            purchase_id: purchaseId,
            purchase_date: input.purchase_date,
            supplier_id: supplier.id,
            purchase_price: unitCost,
            status: 'Available',
            sale_id: null,
            sale_item_id: null,
            store_id: receivingStore,
            notes: `Invoice ${input.supplier_invoice_number.trim()}`,
            created_at: now,
            updated_at: now,
          });
          newMovements.push({
            id: createId('mov'),
            stock_item_id: stockId,
            product_id: product.id,
            serial_number: sn,
            movement_type: 'PURCHASE',
            reference_type: 'PURCHASE',
            reference_id: purchaseId,
            reference_number: purchaseNumber,
            previous_status: null,
            new_status: 'Available',
            notes: `Purchased from ${supplier.name} (${input.supplier_invoice_number.trim()})`,
            created_by: actorName,
            created_at: now,
          });
        }
      }
    }

    const tax = calculateTaxBreakdown(taxableTotal, input.gst_rate, input.tax_mode);
    const amountPaid = input.confirmImmediately
      ? Math.min(tax.grandTotal, Math.max(0, round2(input.amount_paid || 0)))
      : round2(input.amount_paid || 0);
    const balanceDue = round2(Math.max(0, tax.grandTotal - amountPaid));
    const paymentStatus =
      balanceDue <= 0.01 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid';

    const purchase: Purchase = {
      id: purchaseId,
      purchase_number: purchaseNumber,
      supplier_id: supplier.id,
      supplier_invoice_number: input.supplier_invoice_number.trim(),
      purchase_date: input.purchase_date,
      status: input.confirmImmediately ? 'completed' : 'draft',
      tax_mode: input.tax_mode,
      subtotal,
      discount_total: discountTotal,
      taxable_amount: taxableTotal,
      gst_rate: input.gst_rate,
      cgst_amount: tax.cgst,
      sgst_amount: tax.sgst,
      igst_amount: tax.igst,
      gst_total: tax.gstTotal,
      grand_total: tax.grandTotal,
      amount_paid: amountPaid,
      balance_due: balanceDue,
      payment_mode: input.payment_mode,
      payment_status: paymentStatus,
      notes: input.notes.trim(),
      attachment_name: input.attachment_name,
      attachment_data_url: input.attachment_data_url,
      created_by: existingPurchase?.created_by || actorName,
      created_at: existingPurchase?.created_at || now,
      updated_at: now,
    };

    const newPayments: Payment[] = [];
    if (input.confirmImmediately && amountPaid > 0) {
      newPayments.push({
        id: createId('pay'),
        reference_type: 'purchase',
        reference_id: purchaseId,
        party_id: supplier.id,
        party_name: supplier.name,
        payment_date: input.purchase_date,
        mode: input.payment_mode,
        amount: amountPaid,
        notes: `Initial payment for ${purchaseNumber}`,
        created_by: actorName,
        created_at: now,
      });
    }

    setDb((prev) => ({
      ...prev,
      purchases: existingPurchase
        ? prev.purchases.map((p) => (p.id === purchaseId ? purchase : p))
        : [purchase, ...prev.purchases],
      purchase_items: [
        ...prev.purchase_items.filter((pi) => pi.purchase_id !== purchaseId),
        ...builtItems,
      ],
      stock_items: [...newStockItems, ...prev.stock_items],
      stock_movements: [...newMovements, ...prev.stock_movements],
      payments: [...newPayments, ...prev.payments],
      next_stock_seq: stockSeq,
      next_purchase_seq: existingPurchase ? prev.next_purchase_seq : prev.next_purchase_seq + 1,
      audit_logs: [
        auditRow(
          'purchase',
          purchaseId,
          purchaseNumber,
          existingPurchase ? 'edit' : 'create',
          input.confirmImmediately
            ? `Confirmed: ${newStockItems.length} unit(s), total ₹${purchase.grand_total.toLocaleString('en-IN')}`
            : `Draft saved: total ₹${purchase.grand_total.toLocaleString('en-IN')}`
        ),
        ...prev.audit_logs,
      ],
    }));

    notify(
      'success',
      input.confirmImmediately
        ? `Purchase ${purchaseNumber} confirmed — ${newStockItems.length} unit(s) added to available inventory.`
        : `Draft purchase ${purchaseNumber} saved.`
    );
    return { ok: true, purchase };
  };

  const deleteDraftPurchase = (purchaseId: string) => {
    const purchase = db.purchases.find((p) => p.id === purchaseId);
    if (!purchase) return { ok: false, error: 'Purchase not found.' };
    if (purchase.status !== 'draft') {
      return { ok: false, error: 'Completed purchases cannot be deleted. Use controlled reversal instead.' };
    }
    setDb((prev) => ({
      ...prev,
      purchases: prev.purchases.filter((p) => p.id !== purchaseId),
      purchase_items: prev.purchase_items.filter((pi) => pi.purchase_id !== purchaseId),
      audit_logs: [auditRow('purchase', purchaseId, purchase.purchase_number, 'delete', 'Draft purchase deleted'), ...prev.audit_logs],
    }));
    notify('info', `Draft purchase ${purchase.purchase_number} removed.`);
    return { ok: true };
  };

  const reverseCompletedPurchase = (purchaseId: string, reason: string) => {
    if (!allowed('purchase.reverse')) {
      return { ok: false, error: 'Only an Admin or Manager can reverse a completed purchase.' };
    }
    if (!reason.trim()) {
      return { ok: false, error: 'A reversal reason is mandatory.' };
    }
    const purchase = db.purchases.find((p) => p.id === purchaseId);
    if (!purchase) return { ok: false, error: 'Purchase not found.' };
    if (purchase.status !== 'completed') {
      return { ok: false, error: 'Only completed purchases can be reversed.' };
    }
    const linkedStock = db.stock_items.filter((s) => s.purchase_id === purchaseId);
    const soldOrModified = linkedStock.filter((s) => s.status !== 'Available');
    if (soldOrModified.length > 0) {
      return {
        ok: false,
        error: `Cannot reverse: ${soldOrModified.length} unit(s) from this purchase are already Sold/Returned/Damaged.`,
      };
    }

    const now = new Date().toISOString();
    const reversalMovements: StockMovement[] = linkedStock.map((s) => ({
      id: createId('mov'),
      stock_item_id: s.id,
      product_id: s.product_id,
      serial_number: s.serial_number,
      movement_type: 'PURCHASE_REVERSAL',
      reference_type: 'PURCHASE',
      reference_id: purchase.id,
      reference_number: purchase.purchase_number,
      previous_status: s.status,
      new_status: 'Returned',
      notes: `Purchase reversed: ${reason.trim()}`,
      created_by: actorName,
      created_at: now,
    }));

    const linkedIds = new Set(linkedStock.map((s) => s.id));
    setDb((prev) => ({
      ...prev,
      purchases: prev.purchases.map((p) =>
        p.id === purchaseId
          ? {
              ...p,
              status: 'reversed',
              balance_due: 0,
              reversal_reason: reason.trim(),
              reversed_at: now,
              updated_at: now,
            }
          : p
      ),
      stock_items: prev.stock_items.map((s) =>
        linkedIds.has(s.id)
          ? { ...s, status: 'Returned', notes: `Reversed (${purchase.purchase_number})`, updated_at: now }
          : s
      ),
      stock_movements: [...reversalMovements, ...prev.stock_movements],
      audit_logs: [auditRow('purchase', purchase.id, purchase.purchase_number, 'reverse', `Reversed: ${reason.trim()}`), ...prev.audit_logs],
    }));

    notify('info', `Purchase ${purchase.purchase_number} reversed and ${linkedStock.length} unit(s) removed from available stock.`);
    return { ok: true };
  };

  const recordPurchasePayment = (
    purchaseId: string,
    amount: number,
    mode: PaymentMode,
    date: string,
    notes: string
  ) => {
    const purchase = db.purchases.find((p) => p.id === purchaseId);
    if (!purchase || purchase.status !== 'completed') {
      return { ok: false, error: 'Active completed purchase not found.' };
    }
    const cleanAmount = round2(amount);
    if (cleanAmount <= 0 || cleanAmount > round2(purchase.balance_due + 0.01)) {
      return { ok: false, error: 'Payment amount must be greater than 0 and not exceed balance due.' };
    }
    const supplier = db.suppliers.find((s) => s.id === purchase.supplier_id);
    const now = new Date().toISOString();
    const newPaid = round2(purchase.amount_paid + cleanAmount);
    const newBalance = round2(Math.max(0, purchase.grand_total - newPaid));
    const payment: Payment = {
      id: createId('pay'),
      reference_type: 'purchase',
      reference_id: purchase.id,
      party_id: purchase.supplier_id,
      party_name: supplier?.name || 'Supplier',
      payment_date: date || todayISO(),
      mode,
      amount: cleanAmount,
      notes: notes.trim() || `Settlement for ${purchase.purchase_number}`,
      created_by: actorName,
      created_at: now,
    };

    setDb((prev) => ({
      ...prev,
      purchases: prev.purchases.map((p) =>
        p.id === purchaseId
          ? {
              ...p,
              amount_paid: newPaid,
              balance_due: newBalance,
              payment_status: newBalance <= 0.01 ? 'paid' : 'partial',
              updated_at: now,
            }
          : p
      ),
      payments: [payment, ...prev.payments],
      audit_logs: [auditRow('purchase', purchase.id, purchase.purchase_number, 'payment', `${mode} ₹${cleanAmount.toLocaleString('en-IN')} paid`), ...prev.audit_logs],
    }));
    notify('success', `Recorded supplier payment of ₹${cleanAmount.toLocaleString('en-IN')}.`);
    return { ok: true };
  };

  const saveCustomer = (input: Omit<Customer, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    if (!input.name.trim() || !input.mobile.trim()) {
      return { ok: false, error: 'Customer name and mobile number are required.' };
    }
    if (!input.id && !input.address.trim()) {
      return { ok: false, error: 'Customer address is required.' };
    }
    const taxIds = resolveTaxIds(input.gstin, input.pan);
    if (taxIds.error) return { ok: false, error: taxIds.error };
    const now = new Date().toISOString();
    let saved: Customer;
    if (input.id) {
      const existing = db.customers.find((c) => c.id === input.id);
      if (!existing) return { ok: false, error: 'Customer not found.' };
      saved = {
        ...existing,
        ...input,
        name: input.name.trim(),
        mobile: input.mobile.trim(),
        address: input.address.trim(),
        gstin: taxIds.gstin,
        pan: taxIds.pan,
        updated_at: now,
      };
      setDb((prev) => ({
        ...prev,
        customers: prev.customers.map((c) => (c.id === saved.id ? saved : c)),
      }));
      notify('success', `Updated customer ${saved.name}`);
    } else {
      saved = {
        id: createId('cust'),
        name: input.name.trim(),
        mobile: input.mobile.trim(),
        address: input.address.trim(),
        gstin: taxIds.gstin,
        pan: taxIds.pan,
        created_at: now,
        updated_at: now,
      };
      setDb((prev) => ({ ...prev, customers: [saved, ...prev.customers] }));
      notify('success', `Added customer ${saved.name}`);
    }
    return { ok: true, customer: saved };
  };

  const createSale = (input: CreateSaleInput) => {
    if (!allowed('sale.create')) return denied('create sales bills');
    if (!input.items.length) {
      return { ok: false, error: 'Add at least one available coin or bar to create an invoice.' };
    }

    // Strict stock availability & uniqueness check (a stock item can NEVER be sold twice)
    const seenStockIds = new Set<string>();
    for (const line of input.items) {
      if (seenStockIds.has(line.stock_item_id)) {
        return { ok: false, error: 'The same serial number cannot be billed twice in one invoice.' };
      }
      seenStockIds.add(line.stock_item_id);
      const stock = db.stock_items.find((s) => s.id === line.stock_item_id);
      if (!stock) {
        return { ok: false, error: 'Selected stock item could not be found.' };
      }
      if (stock.status !== 'Available') {
        return {
          ok: false,
          error: `Serial "${stock.serial_number}" is currently marked as ${stock.status} and cannot be sold.`,
        };
      }
    }

    const now = new Date().toISOString();
    let resolvedCustomerId = input.customer_id;
    let newCustomerRecord: Customer | null = null;
    let updatedCustomerRecord: Customer | null = null;
    const taxIds = resolveTaxIds(input.customer_gstin, input.customer_pan);
    if (taxIds.error) return { ok: false, error: `Customer ${taxIds.error}` };
    const customerGstin = taxIds.gstin;
    const customerPan = taxIds.pan;
    const customerAddress = input.customer_address.trim();
    const customerMobile = input.customer_mobile.trim();
    const existingCustomer = resolvedCustomerId
      ? db.customers.find((c) => c.id === resolvedCustomerId) || null
      : null;
    if (resolvedCustomerId && !existingCustomer) {
      return { ok: false, error: 'Selected customer could not be found.' };
    }
    const savingNew = !existingCustomer && !!input.save_new_customer;
    // Not saved and not an existing customer = a one-off (walk-in) bill.
    const isWalkIn = !existingCustomer && !savingNew;
    const customerName = input.customer_name.trim() || (isWalkIn ? 'Walk-in Customer' : '');

    if (savingNew) {
      if (!customerName || !customerMobile || !customerAddress) {
        return {
          ok: false,
          error: 'To save a new customer, enter name, mobile and address (or untick Save for a one-off bill).',
        };
      }
      newCustomerRecord = {
        id: createId('cust'),
        name: customerName,
        mobile: customerMobile,
        address: customerAddress,
        gstin: customerGstin,
        pan: customerPan,
        created_at: now,
        updated_at: now,
      };
      resolvedCustomerId = newCustomerRecord.id;
    } else if (existingCustomer) {
      if (!customerName) return { ok: false, error: 'Enter customer name.' };
      // Address / GSTIN / PAN filled in or corrected while billing are kept on the customer too.
      if (
        existingCustomer.address !== customerAddress ||
        existingCustomer.gstin !== customerGstin ||
        (existingCustomer.pan || '') !== customerPan
      ) {
        updatedCustomerRecord = {
          ...existingCustomer,
          address: customerAddress,
          gstin: customerGstin,
          pan: customerPan,
          updated_at: now,
        };
      }
    }

    const saleId = createId('sale');
    const invoiceNumber = `${db.shop_settings.invoice_prefix}${db.shop_settings.next_invoice_number}`;

    let subtotal = 0;
    let discountTotal = 0;
    let taxableTotal = 0;
    const saleItems: SaleItem[] = [];
    const movements: StockMovement[] = [];
    const stockSaleItemMap = new Map<string, string>();

    for (const line of input.items) {
      const stock = db.stock_items.find((s) => s.id === line.stock_item_id)!;
      const product = db.products.find((p) => p.id === stock.product_id)!;

      const grossLine = round2(product.weight_grams * line.rate_per_gram + (line.making_charges || 0));
      const lineDiscount = Math.max(0, round2(line.discount || 0));
      const lineTaxable = Math.max(0, round2(grossLine - lineDiscount));
      const lineGst = round2((lineTaxable * line.gst_rate) / 100);
      const lineTotal = round2(lineTaxable + lineGst);

      subtotal = round2(subtotal + grossLine);
      discountTotal = round2(discountTotal + lineDiscount);
      taxableTotal = round2(taxableTotal + lineTaxable);

      const saleItemId = createId('si');
      stockSaleItemMap.set(stock.id, saleItemId);

      saleItems.push({
        id: saleItemId,
        sale_id: saleId,
        product_id: product.id,
        stock_item_id: stock.id,
        serial_number: stock.serial_number,
        product_name: product.name,
        sku_code: product.sku_code,
        metal: product.metal,
        purity: product.purity,
        weight_grams: product.weight_grams,
        hsn_code: product.hsn_code,
        rate_per_gram: round2(line.rate_per_gram),
        making_charges: round2(line.making_charges || 0),
        discount: lineDiscount,
        taxable_amount: lineTaxable,
        gst_rate: line.gst_rate,
        gst_amount: lineGst,
        line_total: lineTotal,
        purchase_cost_snapshot: stock.purchase_price,
        returned: false,
        created_at: now,
      });

      movements.push({
        id: createId('mov'),
        stock_item_id: stock.id,
        product_id: product.id,
        serial_number: stock.serial_number,
        movement_type: 'SALE',
        reference_type: 'SALE',
        reference_id: saleId,
        reference_number: invoiceNumber,
        previous_status: 'Available',
        new_status: 'Sold',
        notes: `Sold to ${customerName}`,
        created_by: actorName,
        created_at: now,
      });
    }

    const tax = calculateTaxBreakdown(taxableTotal, input.gst_rate, input.tax_mode);
    const positive = input.payments
      .filter((p) => p.amount > 0)
      .map((p) => ({ ...p, amount: round2(p.amount) }));
    // All URD (old gold) lines of the bill become one payment line, split over the customer's URD bills.
    const urdTotal = round2(positive.filter((p) => p.mode === URD_MODE).reduce((sum, p) => sum + p.amount, 0));
    const validPayments: SplitPaymentInput[] = positive.filter((p) => p.mode !== URD_MODE);
    let urdAllocations: { urd_bill_id: string; amount: number }[] = [];
    if (urdTotal > 0) {
      if (!existingCustomer) {
        return { ok: false, error: 'URD (Old Gold) can only be used for a saved customer who has URD bills.' };
      }
      const alloc = allocateUrd(existingCustomer.id, urdTotal, db.urd_bills, db.urd_adjustments);
      if (!alloc.ok) return { ok: false, error: alloc.error };
      urdAllocations = alloc.allocations;
      validPayments.unshift({ mode: URD_MODE, amount: urdTotal, notes: 'URD (old gold) adjusted' });
    }
    const totalReceived = round2(validPayments.reduce((sum, p) => sum + p.amount, 0));

    if (totalReceived > round2(tax.grandTotal + 0.05)) {
      return {
        ok: false,
        error: 'Total received payment exceeds the invoice Grand Total.',
      };
    }

    const balanceDue = round2(Math.max(0, tax.grandTotal - totalReceived));
    const paymentStatus =
      balanceDue <= 0.01 ? 'paid' : totalReceived > 0 ? 'partial' : 'unpaid';

    const sale: Sale = {
      id: saleId,
      invoice_number: invoiceNumber,
      sale_date: input.sale_date || todayISO(),
      customer_id: resolvedCustomerId,
      customer_name: customerName,
      customer_mobile: customerMobile,
      customer_gstin: customerGstin,
      customer_pan: customerPan,
      customer_address: customerAddress,
      is_walk_in: isWalkIn,
      tax_mode: input.tax_mode,
      subtotal,
      discount_total: discountTotal,
      taxable_amount: taxableTotal,
      gst_rate: input.gst_rate,
      cgst_amount: tax.cgst,
      sgst_amount: tax.sgst,
      igst_amount: tax.igst,
      gst_total: tax.gstTotal,
      grand_total: tax.grandTotal,
      amount_received: totalReceived,
      balance_due: balanceDue,
      payment_status: paymentStatus,
      notes: input.notes.trim(),
      gold_rate_snapshot: getLatestRate('Gold'),
      silver_rate_snapshot: getLatestRate('Silver'),
      status: 'completed',
      created_by: actorName,
      created_at: now,
      updated_at: now,
    };

    const paymentRecords: Payment[] = validPayments.map((p) => ({
      id: createId('pay'),
      reference_type: 'sale',
      reference_id: saleId,
      party_id: resolvedCustomerId,
      party_name: customerName,
      payment_date: sale.sale_date,
      mode: p.mode,
      amount: p.amount,
      reference_no: p.reference_no?.trim() || '',
      notes: p.notes?.trim() || `Invoice ${invoiceNumber}`,
      created_by: actorName,
      created_at: now,
    }));
    const urdPayment = paymentRecords.find((p) => p.mode === URD_MODE);
    const urdAdjustments: UrdAdjustment[] = urdPayment
      ? urdAllocations.map((a) => ({
          id: createId('urda'),
          urd_bill_id: a.urd_bill_id,
          sale_id: saleId,
          payment_id: urdPayment.id,
          customer_id: resolvedCustomerId!,
          amount: a.amount,
          created_by: actorName,
          created_at: now,
        }))
      : [];

    setDb((prev) => ({
      ...prev,
      customers: newCustomerRecord
        ? [newCustomerRecord, ...prev.customers]
        : updatedCustomerRecord
          ? prev.customers.map((c) => (c.id === updatedCustomerRecord!.id ? updatedCustomerRecord! : c))
          : prev.customers,
      sales: [sale, ...prev.sales],
      sale_items: [...saleItems, ...prev.sale_items],
      payments: [...paymentRecords, ...prev.payments],
      urd_adjustments: urdAdjustments.length ? [...urdAdjustments, ...prev.urd_adjustments] : prev.urd_adjustments,
      stock_items: prev.stock_items.map((s) =>
        stockSaleItemMap.has(s.id)
          ? {
              ...s,
              status: 'Sold',
              sale_id: saleId,
              sale_item_id: stockSaleItemMap.get(s.id)!,
              updated_at: now,
            }
          : s
      ),
      stock_movements: [...movements, ...prev.stock_movements],
      audit_logs: [
        auditRow('sale', saleId, invoiceNumber, 'create', `Invoice created: ${saleItems.length} item(s), total ₹${sale.grand_total.toLocaleString('en-IN')}`),
        ...prev.audit_logs,
      ],
      shop_settings: {
        ...prev.shop_settings,
        next_invoice_number: prev.shop_settings.next_invoice_number + 1,
      },
    }));

    // In Cloud Mode the billing screen confirms the save only after the database accepts it.
    if (!isCloudMode) notify('success', `Invoice ${invoiceNumber} saved — ${saleItems.length} item(s) marked Sold.`);
    return { ok: true, sale, items: saleItems, payments: paymentRecords };
  };

  const recordSalePayment = (
    saleId: string,
    amount: number,
    mode: PaymentMode,
    date: string,
    notes: string
  ) => {
    if (!allowed('sale.create')) return denied('collect payments on sales bills');
    const sale = db.sales.find((s) => s.id === saleId);
    if (!sale) return { ok: false, error: 'Invoice not found.' };
    const cleanAmount = round2(amount);
    if (cleanAmount <= 0 || cleanAmount > round2(sale.balance_due + 0.01)) {
      return { ok: false, error: 'Payment amount must be greater than 0 and not exceed balance due.' };
    }
    let urdAllocations: { urd_bill_id: string; amount: number }[] = [];
    if (mode === URD_MODE) {
      if (!sale.customer_id) return { ok: false, error: 'URD (Old Gold) can only be used for a saved customer.' };
      const alloc = allocateUrd(sale.customer_id, cleanAmount, db.urd_bills, db.urd_adjustments);
      if (!alloc.ok) return { ok: false, error: alloc.error };
      urdAllocations = alloc.allocations;
    }
    const now = new Date().toISOString();
    const newReceived = round2(sale.amount_received + cleanAmount);
    const newBalance = round2(Math.max(0, sale.grand_total - newReceived));

    const payment: Payment = {
      id: createId('pay'),
      reference_type: 'sale',
      reference_id: sale.id,
      party_id: sale.customer_id,
      party_name: sale.customer_name,
      payment_date: date || todayISO(),
      mode,
      amount: cleanAmount,
      notes: notes.trim() || `Balance collection for ${sale.invoice_number}`,
      created_by: actorName,
      created_at: now,
    };
    const urdAdjustments: UrdAdjustment[] = urdAllocations.map((a) => ({
      id: createId('urda'),
      urd_bill_id: a.urd_bill_id,
      sale_id: sale.id,
      payment_id: payment.id,
      customer_id: sale.customer_id!,
      amount: a.amount,
      created_by: actorName,
      created_at: now,
    }));

    setDb((prev) => ({
      ...prev,
      sales: prev.sales.map((s) =>
        s.id === saleId
          ? {
              ...s,
              amount_received: newReceived,
              balance_due: newBalance,
              payment_status: newBalance <= 0.01 ? 'paid' : 'partial',
              updated_at: now,
            }
          : s
      ),
      payments: [payment, ...prev.payments],
      audit_logs: [auditRow('sale', sale.id, sale.invoice_number, 'payment', `${mode} ₹${cleanAmount.toLocaleString('en-IN')} received`), ...prev.audit_logs],
      urd_adjustments: urdAdjustments.length ? [...urdAdjustments, ...prev.urd_adjustments] : prev.urd_adjustments,
    }));
    notify('success', `Received ₹${cleanAmount.toLocaleString('en-IN')} against ${sale.invoice_number}.`);
    return { ok: true };
  };

  const logAttachmentChange = (ownerType: 'sale' | 'purchase', ownerId: string, billNumber: string, summary: string) => {
    if (isCloudMode) return; // jwms_save_invoice_attachment / jwms_delete_invoice_attachment log it
    setDb((prev) => ({
      ...prev,
      audit_logs: [
        makeAuditLog({ entity_type: ownerType, entity_id: ownerId, entity_number: billNumber, action: 'attachment', summary, user_name: actorName }),
        ...prev.audit_logs,
      ],
    }));
  };

  const updateSale = (saleId: string, input: SaleEditInput) => {
    if (!allowed('bill.edit')) return { ok: false, error: 'Only an Admin can edit invoices.' };
    const res = planSaleEdit(db, saleId, input, actorName);
    if (!res.ok) return { ok: false, error: res.error };
    const plan = res.plan;
    setDb((prev) => applySaleEdit(prev, plan), { kind: 'sale', id: saleId });
    if (!isCloudMode) notify('success', `Invoice ${plan.sale.invoice_number} updated.`);
    return { ok: true, sale: plan.sale };
  };

  const updatePurchase = (purchaseId: string, input: SavePurchaseInput) => {
    if (!allowed('bill.edit')) return { ok: false, error: 'Only an Admin can edit purchases.' };
    const res = planPurchaseEdit(db, purchaseId, input, actorName);
    if (!res.ok) return { ok: false, error: res.error };
    const plan = res.plan;
    setDb((prev) => applyPurchaseEdit(prev, plan), { kind: 'purchase', id: purchaseId });
    notify('success', `Purchase ${plan.purchase.purchase_number} updated.`);
    return { ok: true, purchase: plan.purchase };
  };

  const processReturn = (input: ProcessReturnInput) => {
    if (!allowed('sale.create')) return denied('process sales returns');
    if (input.refund_mode === URD_MODE && input.refund_amount > 0) {
      return { ok: false, error: 'Refunds are paid by Cash, Pine Labs Machine or Bank Transfer, not URD.' };
    }
    const sale = db.sales.find((s) => s.id === input.sale_id);
    if (!sale) return { ok: false, error: 'Original sales invoice not found.' };

    const saleItem = db.sale_items.find(
      (si) => si.id === input.sale_item_id && si.sale_id === sale.id
    );
    if (!saleItem) {
      return { ok: false, error: 'Selected item does not belong to this invoice.' };
    }
    if (saleItem.returned) {
      return { ok: false, error: 'This item has already been returned.' };
    }

    const stockItem = db.stock_items.find((s) => s.id === saleItem.stock_item_id);
    if (!stockItem || stockItem.status !== 'Sold') {
      return {
        ok: false,
        error: 'Inventory verification failed: item is not currently recorded as Sold.',
      };
    }
    if (!input.reason.trim()) {
      return { ok: false, error: 'Please specify a return reason.' };
    }

    const now = new Date().toISOString();
    const returnNumber = `RET-${new Date().getFullYear()}-${String(db.next_return_seq).padStart(3, '0')}`;
    const refundAmount = Math.max(0, round2(input.refund_amount));
    const newStockStatus: StockStatus = input.restock_to_available ? 'Available' : 'Damaged';

    const salesReturn: SalesReturn = {
      id: createId('ret'),
      return_number: returnNumber,
      sale_id: sale.id,
      invoice_number: sale.invoice_number,
      sale_item_id: saleItem.id,
      stock_item_id: stockItem.id,
      serial_number: stockItem.serial_number,
      product_name: saleItem.product_name,
      customer_id: sale.customer_id,
      customer_name: sale.customer_name,
      return_date: input.return_date || todayISO(),
      reason: input.reason.trim(),
      resolution: input.resolution,
      refund_amount: refundAmount,
      refund_mode: input.refund_mode,
      restock_to_available: input.restock_to_available,
      created_by: actorName,
      created_at: now,
    };

    const movement: StockMovement = {
      id: createId('mov'),
      stock_item_id: stockItem.id,
      product_id: stockItem.product_id,
      serial_number: stockItem.serial_number,
      movement_type: input.restock_to_available ? 'RETURN_RESTOCK' : 'RETURN_DAMAGED',
      reference_type: 'RETURN',
      reference_id: salesReturn.id,
      reference_number: returnNumber,
      previous_status: 'Sold',
      new_status: newStockStatus,
      notes: `Return from ${sale.invoice_number}: ${input.reason.trim()}`,
      created_by: actorName,
      created_at: now,
    };

    const refundPayment: Payment | null =
      refundAmount > 0
        ? {
            id: createId('pay'),
            reference_type: 'refund',
            reference_id: salesReturn.id,
            party_id: sale.customer_id,
            party_name: sale.customer_name,
            payment_date: salesReturn.return_date,
            mode: input.refund_mode,
            amount: refundAmount,
            notes: `${input.resolution === 'exchange' ? 'Exchange credit' : 'Refund'} for ${returnNumber} (${sale.invoice_number})`,
            created_by: actorName,
            created_at: now,
          }
        : null;

    const allSaleItems = db.sale_items.filter((si) => si.sale_id === sale.id);
    const allReturnedNow = allSaleItems.every(
      (si) => si.id === saleItem.id || si.returned
    );

    setDb((prev) => ({
      ...prev,
      returns: [salesReturn, ...prev.returns],
      sale_items: prev.sale_items.map((si) =>
        si.id === saleItem.id ? { ...si, returned: true } : si
      ),
      sales: prev.sales.map((s) =>
        s.id === sale.id
          ? {
              ...s,
              status: allReturnedNow ? 'returned' : 'partial_return',
              updated_at: now,
            }
          : s
      ),
      stock_items: prev.stock_items.map((st) =>
        st.id === stockItem.id
          ? {
              ...st,
              status: newStockStatus,
              sale_id: null,
              sale_item_id: null,
              notes: `Returned via ${returnNumber}`,
              updated_at: now,
            }
          : st
      ),
      stock_movements: [movement, ...prev.stock_movements],
      payments: refundPayment ? [refundPayment, ...prev.payments] : prev.payments,
      next_return_seq: prev.next_return_seq + 1,
    }));

    notify(
      'success',
      `Return ${returnNumber} confirmed — ${stockItem.serial_number} moved to ${newStockStatus}.`
    );
    return { ok: true, salesReturn };
  };

  // ---------------------------------------------------------------------
  // Stores
  // ---------------------------------------------------------------------

  /** The store new stock goes to when none is chosen: the first active store. */
  function defaultStoreId(): string | null {
    return db.stores.find((st) => st.active)?.id ?? null;
  }

  const saveStore = (input: { id?: string; code: string; name: string; address: string; active: boolean }) => {
    if (!allowed('stores.manage')) return denied('manage stores');
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    if (!code || !name) return { ok: false, error: 'Store code and name are required.' };
    if (db.stores.some((st) => st.code.toUpperCase() === code && st.id !== input.id)) {
      return { ok: false, error: `Store code "${code}" already exists.` };
    }
    const now = new Date().toISOString();
    if (input.id) {
      const existing = db.stores.find((st) => st.id === input.id);
      if (!existing) return { ok: false, error: 'Store not found.' };
      if (!input.active && existing.active && db.stores.filter((st) => st.active).length <= 1) {
        return { ok: false, error: 'At least one store must stay active.' };
      }
      const saved: Store = { ...existing, code, name, address: input.address.trim(), active: input.active, updated_at: now };
      setDb((prev) => ({ ...prev, stores: prev.stores.map((st) => (st.id === saved.id ? saved : st)) }));
      notify('success', `Store ${saved.name} saved.`);
      return { ok: true };
    }
    const saved: Store = { id: createId('store'), code, name, address: input.address.trim(), active: input.active, created_at: now, updated_at: now };
    setDb((prev) => ({ ...prev, stores: [...prev.stores, saved] }));
    notify('success', `Store ${saved.name} added.`);
    return { ok: true };
  };

  const moveStockToStore = (stockIds: string[], toStoreId: string, notes: string) => {
    if (!allowed('stock.move')) return denied('move stock between stores');
    const target = db.stores.find((st) => st.id === toStoreId);
    if (!target || !target.active) return { ok: false, error: 'Choose an active store.' };
    const ids = new Set(stockIds);
    const items = db.stock_items.filter((s) => ids.has(s.id));
    if (!items.length) return { ok: false, error: 'Select at least one item.' };
    const sold = items.filter((s) => s.status === 'Sold');
    if (sold.length) return { ok: false, error: `${sold.length} selected item(s) are sold and cannot be moved.` };
    const moving = items.filter((s) => s.store_id !== toStoreId);
    if (!moving.length) return { ok: false, error: `All selected items are already in ${target.name}.` };
    const now = new Date().toISOString();
    const transfers: StoreTransfer[] = moving.map((s) => ({
      id: createId('xfer'),
      stock_item_id: s.id,
      serial_number: s.serial_number,
      from_store_id: s.store_id,
      to_store_id: toStoreId,
      notes: notes.trim(),
      moved_by: actorName,
      created_at: now,
    }));
    const movingIds = new Set(moving.map((s) => s.id));
    setDb((prev) => ({
      ...prev,
      stock_items: prev.stock_items.map((s) => (movingIds.has(s.id) ? { ...s, store_id: toStoreId, updated_at: now } : s)),
      store_transfers: [...transfers, ...prev.store_transfers],
    }));
    notify('success', `Moved ${moving.length} item(s) to ${target.name}.`);
    return { ok: true, moved: moving.length };
  };

  // ---------------------------------------------------------------------
  // Purchase serial number rules
  // ---------------------------------------------------------------------

  const saveSerialRule = (input: Omit<SerialPrefixRule, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    if (!allowed('settings.edit')) return { ok: false, error: 'Only an Admin can change serial number rules.' };
    const prefix = cleanPrefix(input.prefix);
    const match = input.match_text.trim();
    const digits = Math.round(Number(input.digits));
    if (!prefix) return { ok: false, error: 'Prefix is required.' };
    if (!(digits >= 1 && digits <= 12)) return { ok: false, error: 'Digits must be between 1 and 12.' };
    if (input.active && db.serial_prefix_rules.some((r) => r.active && r.id !== input.id && r.match_text.trim().toUpperCase() === match.toUpperCase())) {
      return { ok: false, error: match ? `An active rule for "${match}" already exists.` : 'An active default rule already exists.' };
    }
    const now = new Date().toISOString();
    const existing = input.id ? db.serial_prefix_rules.find((r) => r.id === input.id) : undefined;
    const saved: SerialPrefixRule = {
      id: existing?.id || createId('spr'),
      match_text: match,
      prefix,
      digits,
      priority: Math.round(Number(input.priority) || 1),
      active: input.active,
      created_at: existing?.created_at || now,
      updated_at: now,
    };
    setDb((prev) => ({
      ...prev,
      serial_prefix_rules: existing
        ? prev.serial_prefix_rules.map((r) => (r.id === saved.id ? saved : r))
        : [...prev.serial_prefix_rules, saved],
    }));
    notify('success', 'Serial number rule saved.');
    return { ok: true };
  };

  const reserveSerials = async (supplierId: string, count: number) => {
    if (!allowed('purchase.create')) return { ok: false, serials: [], error: 'Your role cannot create purchase bills.' };
    const supplier = dbRef.current.suppliers.find((s) => s.id === supplierId);
    if (!supplier) return { ok: false, serials: [], error: 'Select a supplier first.' };
    const rule = matchSerialRule(dbRef.current.serial_prefix_rules, supplier.name);
    if (!rule || count <= 0) return { ok: true, serials: [] };
    if (supabase) {
      try {
        return { ok: true, serials: await reserveCloudSerials(supabase, supplierId, count) };
      } catch (err) {
        return { ok: false, serials: [], error: (err as Error).message };
      }
    }
    // Local Mode: one counter per prefix in this tenant's browser data.
    const counter = dbRef.current.serial_counters.find((c) => c.prefix === rule.prefix);
    const last = counter?.last_value ?? 0;
    const serials = nextSerials(rule.prefix, last, count, rule.digits);
    setDb((prev) => ({
      ...prev,
      serial_counters: counter
        ? prev.serial_counters.map((c) => (c.prefix === rule.prefix ? { ...c, last_value: last + count } : c))
        : [...prev.serial_counters, { id: rule.prefix, prefix: rule.prefix, last_value: last + count }],
    }));
    return { ok: true, serials };
  };

  // ---------------------------------------------------------------------
  // URD (old gold)
  // ---------------------------------------------------------------------

  const saveUrdBill = (input: SaveUrdBillInput) => {
    if (!allowed('urd.create')) return denied('create URD bills');
    const customer = db.customers.find((c) => c.id === input.customer_id);
    if (!customer) return { ok: false, error: 'Select the customer who is handing over the old gold.' };
    if (!input.items.length) return { ok: false, error: 'Add at least one old gold item.' };
    const now = new Date().toISOString();
    const billId = createId('urd');
    const items: UrdBillItem[] = [];
    for (let i = 0; i < input.items.length; i++) {
      const line = input.items[i];
      const gross = Number(line.gross_weight);
      const net = Number(line.net_weight);
      const rate = Number(line.rate_per_gram);
      if (!line.description.trim()) return { ok: false, error: `Line ${i + 1}: enter the item description.` };
      if (!(gross > 0) || !(net > 0)) return { ok: false, error: `Line ${i + 1}: gross and net weight must be more than 0.` };
      if (net > gross + 0.0005) return { ok: false, error: `Line ${i + 1}: net weight cannot be more than gross weight.` };
      if (!(rate > 0)) return { ok: false, error: `Line ${i + 1}: rate must be more than 0.` };
      const amount = line.amount !== undefined && line.amount > 0 ? Math.round(line.amount) : urdLineAmount(net, rate, line.purity);
      if (!(amount > 0)) return { ok: false, error: `Line ${i + 1}: amount must be more than 0.` };
      items.push({
        id: createId('urdi'),
        urd_bill_id: billId,
        description: line.description.trim(),
        gross_weight: Math.round(gross * 1000) / 1000,
        net_weight: Math.round(net * 1000) / 1000,
        purity: line.purity.trim(),
        rate_per_gram: round2(rate),
        amount,
        created_at: now,
      });
    }
    const year = (input.urd_date || todayISO()).slice(0, 4);
    const bill: UrdBill = {
      id: billId,
      urd_number: `URD-${year}-${String(db.next_urd_seq).padStart(4, '0')}`,
      customer_id: customer.id,
      customer_name: customer.name,
      customer_mobile: customer.mobile,
      urd_date: input.urd_date || todayISO(),
      notes: input.notes.trim(),
      total_amount: round2(items.reduce((s, it) => s + it.amount, 0)),
      status: 'active',
      created_by: actorName,
      created_at: now,
      updated_at: now,
    };
    setDb((prev) => ({
      ...prev,
      urd_bills: [bill, ...prev.urd_bills],
      urd_bill_items: [...items, ...prev.urd_bill_items],
      next_urd_seq: prev.next_urd_seq + 1,
      audit_logs: [auditRow('urd', bill.id, bill.urd_number, 'create', `URD bill for ${customer.name}: ₹${bill.total_amount.toLocaleString('en-IN')}`), ...prev.audit_logs],
    }));
    if (!isCloudMode) notify('success', `URD bill ${bill.urd_number} saved: ${customer.name} has ₹${bill.total_amount.toLocaleString('en-IN')} more URD balance.`);
    return { ok: true, bill };
  };

  const cancelUrdBill = (billId: string, reason: string) => {
    if (!allowed('urd.cancel')) return { ok: false, error: 'Only an Admin or Manager can cancel a URD bill.' };
    const bill = db.urd_bills.find((b) => b.id === billId);
    if (!bill) return { ok: false, error: 'URD bill not found.' };
    if (bill.status !== 'active') return { ok: false, error: 'This URD bill is already cancelled.' };
    if (usedOnBill(bill.id, db.urd_adjustments) > 0) {
      return { ok: false, error: 'Part of this URD bill has already been used on a sales bill, so it cannot be cancelled.' };
    }
    if (!reason.trim()) return { ok: false, error: 'Enter a reason for cancelling.' };
    const now = new Date().toISOString();
    setDb((prev) => ({
      ...prev,
      urd_bills: prev.urd_bills.map((b) =>
        b.id === billId ? { ...b, status: 'cancelled', cancel_reason: reason.trim(), updated_at: now } : b
      ),
      audit_logs: [auditRow('urd', bill.id, bill.urd_number, 'cancel', `Cancelled: ${reason.trim()}`), ...prev.audit_logs],
    }));
    notify('info', `URD bill ${bill.urd_number} cancelled.`);
    return { ok: true };
  };


  return (
    <StoreContext.Provider
      value={{
        db,
        isCloudMode,
        cloudStatus,
        cloudEmail,
        syncState,
        clearSyncError,
        waitForSave,
        cloudSignIn,
        cloudSignUp,
        reloadFromCloud,
        currentUser,
        isSuperAdmin,
        superAdminEmail: isCloudMode ? (isSuperAdmin ? cloudEmail : null) : isSuperAdmin ? localSuperAdmin?.email ?? null : null,
        tenantAdmin,
        allowed,
        toasts,
        dismissToast,
        notify,
        loginWithCredentials,
        switchDemoUser,
        logout,
        addUser,
        toggleUserActive,
        changeUserRole,
        updateShopSettings,
        recordMetalRate,
        getLatestRate,
        resetSampleData,
        clearTransactionData,
        quickAddStockUnit,
        restoreBackup,
        saveProduct,
        toggleProductActive,
        importProducts,
        importMmtcStock,
        adjustStockStatus,
        saveStore,
        moveStockToStore,
        saveSerialRule,
        reserveSerials,
        saveUrdBill,
        cancelUrdBill,
        saveSupplier,
        savePurchase,
        deleteDraftPurchase,
        reverseCompletedPurchase,
        recordPurchasePayment,
        saveCustomer,
        createSale,
        recordSalePayment,
        updateSale,
        updatePurchase,
        logAttachmentChange,
        processReturn,
      }}
    >
      {children}
    </StoreContext.Provider>
  );
};

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) {
    throw new Error('useStore must be used inside StoreProvider');
  }
  return ctx;
}
