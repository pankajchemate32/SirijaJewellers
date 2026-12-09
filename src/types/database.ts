/** Tenant user roles. The old names 'owner' / 'staff' are read as 'admin' / 'sales'. */
export type UserRole = 'admin' | 'manager' | 'purchase' | 'sales';
export type MetalType = 'Gold' | 'Silver';
export type ProductType = 'Coin' | 'Bar';
export type StockStatus = 'Available' | 'Sold' | 'Returned' | 'Damaged';
export type TaxMode = 'CGST_SGST' | 'IGST';
export type InvoiceFormat = 'A4' | 'THERMAL';
/**
 * Payment modes. New sales bills use Cash, Pine Labs Machine, Bank Transfer and URD (Old Gold).
 * UPI / Card / Other stay valid so that older bills and payments still read and report correctly.
 */
export type PaymentMode =
  | 'Cash'
  | 'Pine Labs Machine'
  | 'Bank Transfer'
  | 'URD (Old Gold)'
  | 'UPI'
  | 'Card'
  | 'Other';
export const URD_MODE: PaymentMode = 'URD (Old Gold)';
/** Modes offered on a new sales bill / balance collection. */
export const SALE_PAYMENT_MODES: PaymentMode[] = ['Cash', 'Pine Labs Machine', 'Bank Transfer', 'URD (Old Gold)'];
/** Modes for paying a supplier or refunding a customer (URD does not apply). */
export const CASH_BANK_MODES: PaymentMode[] = ['Cash', 'Pine Labs Machine', 'Bank Transfer'];
export type PaymentStatus = 'paid' | 'partial' | 'unpaid';
export type SupplierType = 'MMTC' | 'Bullion Wholesaler' | 'Refinery' | 'Other';
export type PurchaseStatus = 'draft' | 'completed' | 'reversed';
export type SaleStatus = 'completed' | 'returned' | 'partial_return';
export type ReturnResolution = 'refund' | 'exchange';
export type StockMovementType =
  | 'IMPORT'
  | 'PURCHASE'
  | 'PURCHASE_REVERSAL'
  | 'SALE'
  | 'RETURN_RESTOCK'
  | 'RETURN_DAMAGED'
  | 'ADJUSTMENT';

/** A customer of the platform (white-label): one jewellery business with its own data. */
export interface Tenant {
  id: string;
  code: string;
  name: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface User {
  id: string;
  name: string;
  /** Login email. For a username user this is the hidden address <username>@<domain> (see lib/username). */
  email: string;
  /** Set for users who log in with a username instead of an email. Unique across all shops. */
  username?: string;
  role: UserRole;
  pin: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ShopSettings {
  id: string;
  shop_name: string;
  address: string;
  phone: string;
  email: string;
  gstin: string;
  state_code: string;
  invoice_prefix: string;
  next_invoice_number: number;
  invoice_format: InvoiceFormat;
  default_gst_rate: number;
  default_tax_mode: TaxMode;
  default_gold_making_charge: number;
  default_silver_making_charge: number;
  enabled_payment_modes: PaymentMode[];
  /** Tenant logo for screens and invoices (small compressed data URL), or ''. */
  logo_data_url?: string;
  updated_at: string;
}

export interface MetalRate {
  id: string;
  metal: MetalType;
  purity: string;
  rate_per_gram: number;
  effective_at: string;
  updated_by: string;
  notes: string;
  created_at: string;
}

export interface Product {
  id: string;
  sku_code: string;
  name: string;
  metal: MetalType;
  purity: string;
  weight_grams: number;
  type: ProductType;
  hsn_code: string;
  description: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  name: string;
  contact_number: string;
  address: string;
  gstin: string;
  supplier_type: SupplierType;
  created_at: string;
  updated_at: string;
}

export interface Purchase {
  id: string;
  purchase_number: string;
  supplier_id: string;
  supplier_invoice_number: string;
  purchase_date: string; // YYYY-MM-DD
  status: PurchaseStatus;
  tax_mode: TaxMode;
  subtotal: number;
  discount_total: number;
  taxable_amount: number;
  gst_rate: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  gst_total: number;
  grand_total: number;
  amount_paid: number;
  balance_due: number;
  payment_mode: PaymentMode;
  payment_status: PaymentStatus;
  notes: string;
  attachment_name?: string;
  attachment_data_url?: string;
  reversal_reason?: string;
  reversed_at?: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface PurchaseItem {
  id: string;
  purchase_id: string;
  product_id: string;
  quantity: number;
  weight_grams: number;
  rate_per_gram: number;
  making_charges: number;
  discount: number;
  taxable_amount: number;
  gst_rate: number;
  gst_amount: number;
  total_amount: number;
  unit_cost: number;
  serial_numbers: string[];
  created_at: string;
}

export interface StockItem {
  id: string; // Unique internal stock ID e.g. STK-1001
  product_id: string;
  serial_number: string;
  barcode: string;
  purchase_id: string | null;
  purchase_date: string; // YYYY-MM-DD
  supplier_id: string | null;
  purchase_price: number;
  status: StockStatus;
  sale_id: string | null;
  sale_item_id: string | null;
  /** Store / branch where the unit is now. */
  store_id: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface Store {
  id: string;
  code: string;
  name: string;
  address: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

/** One move of a stock unit from one store to another (append-only history). */
export interface StoreTransfer {
  id: string;
  stock_item_id: string;
  serial_number: string;
  from_store_id: string | null;
  to_store_id: string;
  notes: string;
  moved_by: string;
  created_at: string;
}

export type UrdStatus = 'active' | 'cancelled';

/** URD (Unregistered Dealer) bill: old gold bought from / exchanged by a customer. */
export interface UrdBill {
  id: string;
  urd_number: string;
  customer_id: string;
  customer_name: string;
  customer_mobile: string;
  urd_date: string; // YYYY-MM-DD
  notes: string;
  total_amount: number;
  status: UrdStatus;
  cancel_reason?: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface UrdBillItem {
  id: string;
  urd_bill_id: string;
  description: string;
  gross_weight: number;
  net_weight: number;
  purity: string;
  rate_per_gram: number;
  amount: number;
  created_at: string;
}

/** How much of a URD bill's value paid a sales bill (append-only). */
export interface UrdAdjustment {
  id: string;
  urd_bill_id: string;
  sale_id: string;
  payment_id: string;
  customer_id: string;
  amount: number;
  created_by: string;
  created_at: string;
}

/** Supplier-name rule that gives purchase serial numbers a prefix and a running number. */
export interface SerialPrefixRule {
  id: string;
  /** Text the supplier name must contain (case-insensitive). Blank = default rule for every other supplier. */
  match_text: string;
  prefix: string;
  digits: number;
  priority: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

/** Last number used for one prefix. Local Mode only: Online Mode keeps it in the database. */
export interface SerialCounter {
  id: string; // = prefix
  prefix: string;
  last_value: number;
}

export interface Customer {
  id: string;
  name: string;
  mobile: string;
  address: string;
  /** 15-character GSTIN, or ''. */
  gstin: string;
  /** 10-character PAN, or ''. Filled from the GSTIN when one is given. Missing on customers saved before 2026-12-04. */
  pan?: string;
  created_at: string;
  updated_at: string;
}

export interface Sale {
  id: string;
  invoice_number: string;
  sale_date: string; // YYYY-MM-DD
  customer_id: string | null;
  customer_name: string;
  customer_mobile: string;
  customer_gstin: string;
  /** Snapshot of the customer's address on the bill. Missing on bills made before 2026-12-04. */
  customer_address?: string;
  /** Snapshot of the customer's PAN on the bill (from their GSTIN, or entered on its own). */
  customer_pan?: string;
  is_walk_in: boolean;
  tax_mode: TaxMode;
  subtotal: number;
  discount_total: number;
  taxable_amount: number;
  gst_rate: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  gst_total: number;
  grand_total: number;
  amount_received: number;
  balance_due: number;
  payment_status: PaymentStatus;
  notes: string;
  gold_rate_snapshot: number;
  silver_rate_snapshot: number;
  status: SaleStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SaleItem {
  id: string;
  sale_id: string;
  product_id: string;
  stock_item_id: string;
  serial_number: string;
  product_name: string;
  sku_code: string;
  metal: MetalType;
  purity: string;
  weight_grams: number;
  hsn_code: string;
  rate_per_gram: number;
  making_charges: number;
  discount: number;
  taxable_amount: number;
  gst_rate: number;
  gst_amount: number;
  line_total: number;
  purchase_cost_snapshot: number;
  returned: boolean;
  created_at: string;
}

export interface Payment {
  id: string;
  reference_type: 'sale' | 'purchase' | 'refund';
  reference_id: string;
  party_id: string | null;
  party_name: string;
  payment_date: string; // YYYY-MM-DD
  mode: PaymentMode;
  amount: number;
  /** Pine Labs slip / bank UTR (optional). */
  reference_no?: string;
  notes: string;
  created_by: string;
  created_at: string;
}

export interface SalesReturn {
  id: string;
  return_number: string;
  sale_id: string;
  invoice_number: string;
  sale_item_id: string;
  stock_item_id: string;
  serial_number: string;
  product_name: string;
  customer_id: string | null;
  customer_name: string;
  return_date: string; // YYYY-MM-DD
  reason: string;
  resolution: ReturnResolution;
  refund_amount: number;
  refund_mode: PaymentMode;
  restock_to_available: boolean;
  created_by: string;
  created_at: string;
}

export interface StockMovement {
  id: string;
  stock_item_id: string;
  product_id: string;
  serial_number: string;
  movement_type: StockMovementType;
  reference_type: 'IMPORT' | 'PURCHASE' | 'SALE' | 'RETURN' | 'ADJUSTMENT';
  reference_id: string;
  reference_number: string;
  previous_status: StockStatus | null;
  new_status: StockStatus;
  notes: string;
  created_by: string;
  created_at: string;
}

export interface DatabaseState {
  users: User[];
  shop_settings: ShopSettings;
  metal_rates: MetalRate[];
  products: Product[];
  suppliers: Supplier[];
  purchases: Purchase[];
  purchase_items: PurchaseItem[];
  stock_items: StockItem[];
  customers: Customer[];
  sales: Sale[];
  sale_items: SaleItem[];
  payments: Payment[];
  returns: SalesReturn[];
  stock_movements: StockMovement[];
  stores: Store[];
  store_transfers: StoreTransfer[];
  urd_bills: UrdBill[];
  urd_bill_items: UrdBillItem[];
  urd_adjustments: UrdAdjustment[];
  serial_prefix_rules: SerialPrefixRule[];
  serial_counters: SerialCounter[];
  /** Bill change history (Admin only; empty for other roles). */
  audit_logs: AuditLog[];
  next_stock_seq: number;
  next_urd_seq: number;
  next_purchase_seq: number;
  next_return_seq: number;
}

export type NavSection =
  | 'dashboard'
  | 'sales'
  | 'purchases'
  | 'urd'
  | 'inventory'
  | 'customers'
  | 'suppliers'
  | 'masters'
  | 'reports'
  | 'audit'
  | 'settings';

/**
 * Item photos are kept OUTSIDE DatabaseState on purpose: they are loaded on
 * demand (one small compressed image at a time), so the main data load and the
 * Local Mode browser storage stay small.
 *
 * A photo belongs either to a product (catalogue item / SKU, shared by every
 * coin of that SKU) or to one stock unit (a single certificate / serial no.).
 * When both exist, the stock unit's own photo wins.
 */
export type PhotoOwnerType = 'product' | 'stock_item';

export interface ItemPhoto {
  id: string; // `${owner_type}:${owner_id}`
  owner_type: PhotoOwnerType;
  owner_id: string;
  data_url: string; // compressed WebP (or JPEG fallback), base64 data URL
  mime_type: string;
  width: number;
  height: number;
  size_bytes: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export type AuditEntityType = 'sale' | 'purchase' | 'urd';
export type AuditAction = 'create' | 'edit' | 'delete' | 'cancel' | 'reverse' | 'payment' | 'attachment';

/** One field (or bill line) that changed: before/after values as shown to people. */
export interface AuditChange {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
}

/** Who changed which bill, when and how (append-only). */
export interface AuditLog {
  id: string;
  entity_type: AuditEntityType;
  entity_id: string;
  entity_number: string;
  action: AuditAction;
  summary: string;
  changes: AuditChange[];
  user_name: string;
  created_at: string;
}

export type AttachmentOwnerType = 'sale' | 'purchase';

/** Optional photo of a bill (e.g. a card machine slip). Loaded on demand, not with the main data. */
export interface InvoiceAttachment {
  id: string; // `${owner_type}:${owner_id}`
  owner_type: AttachmentOwnerType;
  owner_id: string;
  data_url: string;
  mime_type: string;
  width: number;
  height: number;
  size_bytes: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}
