import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { MetalType, Product, ProductType, StockItem } from '../types/database';

/**
 * Add a missing product (purchase form) or a missing coin / bar (sales bill)
 * without leaving the bill: the half-filled bill stays as it is.
 */

type NewProduct = Omit<Product, 'id' | 'created_at' | 'updated_at'>;

const inputCls =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#C88A12]';
const labelCls = 'block text-xs font-semibold text-slate-600';

const emptyProduct = (): NewProduct => ({
  sku_code: '',
  name: '',
  metal: 'Gold',
  purity: '999.9',
  weight_grams: 0,
  type: 'Coin',
  hsn_code: '',
  description: '',
  active: true,
});

const ProductFields: React.FC<{ value: NewProduct; onChange: (p: NewProduct) => void }> = ({ value: p, onChange }) => (
  <div className="grid grid-cols-2 gap-3">
    <div className="col-span-2">
      <label className={labelCls}>Product name *</label>
      <input className={inputCls} value={p.name} onChange={(e) => onChange({ ...p, name: e.target.value })} placeholder="e.g. 5 gm Gold 999.9 Coin Laxmi" />
    </div>
    <div>
      <label className={labelCls}>SKU code *</label>
      <input className={`${inputCls} font-mono-num uppercase`} value={p.sku_code} onChange={(e) => onChange({ ...p, sku_code: e.target.value })} />
    </div>
    <div>
      <label className={labelCls}>Weight (gm) *</label>
      <input
        type="number"
        min={0}
        step="0.001"
        className={`${inputCls} font-mono-num`}
        value={p.weight_grams || ''}
        onChange={(e) => onChange({ ...p, weight_grams: parseFloat(e.target.value) || 0 })}
      />
    </div>
    <div>
      <label className={labelCls}>Metal</label>
      <select
        className={inputCls}
        value={p.metal}
        onChange={(e) => {
          const metal = e.target.value as MetalType;
          onChange({ ...p, metal });
        }}
      >
        <option value="Gold">Gold</option>
        <option value="Silver">Silver</option>
      </select>
    </div>
    <div>
      <label className={labelCls}>Purity</label>
      <input className={inputCls} value={p.purity} onChange={(e) => onChange({ ...p, purity: e.target.value })} />
    </div>
    <div>
      <label className={labelCls}>Type</label>
      <select className={inputCls} value={p.type} onChange={(e) => onChange({ ...p, type: e.target.value as ProductType })}>
        <option value="Coin">Coin</option>
        <option value="Bar">Bar</option>
      </select>
    </div>
    <div>
      <label className={labelCls}>HSN</label>
      <input
        className={`${inputCls} font-mono-num`}
        value={p.hsn_code}
        onChange={(e) => onChange({ ...p, hsn_code: e.target.value })}
        placeholder={p.metal === 'Gold' ? '71141910' : '71141110'}
      />
    </div>
  </div>
);

const Modal: React.FC<{ title: string; subtitle: string; onClose: () => void; children: React.ReactNode }> = ({ title, subtitle, onClose, children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/40 px-4 py-8" role="dialog" aria-modal="true">
    <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-bold text-slate-900">{title}</h3>
          <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="mt-4">{children}</div>
    </div>
  </div>
);

const Footer: React.FC<{ error: string; onClose: () => void; saveLabel: string }> = ({ error, onClose, saveLabel }) => (
  <>
    {error && <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
    <div className="mt-5 flex justify-end gap-2">
      <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
        Cancel
      </button>
      <button type="submit" className="rounded-lg bg-[#C88A12] px-4 py-2 text-sm font-semibold text-white hover:bg-[#AE750B]">
        {saveLabel}
      </button>
    </div>
  </>
);

/** Purchase form: a new product, picked on the line straight away. */
export const QuickAddProductModal: React.FC<{ onClose: () => void; onAdded: (p: Product) => void }> = ({ onClose, onAdded }) => {
  const { saveProduct } = useStore();
  const [product, setProduct] = useState<NewProduct>(emptyProduct);
  const [error, setError] = useState('');
  return (
    <Modal title="Add a new product" subtitle="It is added to the product master and picked on this line. Your purchase stays as it is." onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const res = saveProduct(product);
          if (!res.ok || !res.product) {
            setError(res.error || 'Could not add the product.');
            return;
          }
          onAdded(res.product);
        }}
      >
        <ProductFields value={product} onChange={setProduct} />
        <Footer error={error} onClose={onClose} saveLabel="Add product" />
      </form>
    </Modal>
  );
};

/** Sales bill: a coin / bar that is not in stock yet, added to stock and to the bill. */
export const QuickAddStockModal: React.FC<{ onClose: () => void; onAdded: (stock: StockItem, product: Product) => void }> = ({ onClose, onAdded }) => {
  const { db, quickAddStockUnit } = useStore();
  const activeProducts = db.products.filter((p) => p.active);
  const activeStores = db.stores.filter((s) => s.active);
  const [productId, setProductId] = useState(activeProducts[0]?.id || '');
  const [isNew, setIsNew] = useState(activeProducts.length === 0);
  const [product, setProduct] = useState<NewProduct>(emptyProduct);
  const [serial, setSerial] = useState('');
  const [barcode, setBarcode] = useState('');
  const [cost, setCost] = useState('');
  const [storeId, setStoreId] = useState(activeStores[0]?.id || '');
  const [error, setError] = useState('');

  return (
    <Modal
      title="Add a missing item"
      subtitle="For a coin or bar that is in the shop but not in stock yet. It is added to stock and to this bill; the bill stays as it is."
      onClose={onClose}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const res = quickAddStockUnit({
            ...(isNew ? { newProduct: product } : { product_id: productId }),
            serial_number: serial,
            barcode,
            purchase_price: parseFloat(cost) || 0,
            store_id: storeId || null,
          });
          if (!res.ok || !res.stock || !res.product) {
            setError(res.error || 'Could not add the item.');
            return;
          }
          onAdded(res.stock, res.product);
        }}
      >
        <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-semibold">
          <button type="button" onClick={() => setIsNew(false)} disabled={activeProducts.length === 0} className={`rounded-md px-3 py-1.5 ${!isNew ? 'bg-white shadow-xs' : 'text-slate-600'}`}>
            Existing product
          </button>
          <button type="button" onClick={() => setIsNew(true)} className={`rounded-md px-3 py-1.5 ${isNew ? 'bg-white shadow-xs' : 'text-slate-600'}`}>
            New product
          </button>
        </div>
        {isNew ? (
          <ProductFields value={product} onChange={setProduct} />
        ) : (
          <div>
            <label className={labelCls}>Product *</label>
            <select className={inputCls} value={productId} onChange={(e) => setProductId(e.target.value)}>
              {activeProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.weight_grams}g · {p.sku_code})
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className={labelCls}>Certificate / serial no. *</label>
            <input className={`${inputCls} font-mono-num`} value={serial} onChange={(e) => setSerial(e.target.value)} autoFocus />
          </div>
          <div>
            <label className={labelCls}>Purchase cost (₹)</label>
            <input type="number" min={0} step="0.01" className={`${inputCls} font-mono-num`} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0" />
          </div>
          <div>
            <label className={labelCls}>Store</label>
            <select className={inputCls} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              {activeStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2">
            <label className={labelCls}>Barcode (optional)</label>
            <input className={`${inputCls} font-mono-num`} value={barcode} onChange={(e) => setBarcode(e.target.value)} />
          </div>
        </div>
        <Footer error={error} onClose={onClose} saveLabel="Add to stock & bill" />
      </form>
    </Modal>
  );
};
