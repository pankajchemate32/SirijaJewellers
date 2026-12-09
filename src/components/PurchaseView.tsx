import React from 'react';
import { FileText, Pencil } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { Purchase } from '../types/database';
import { formatDateDisplay, formatDateTimeDisplay, formatINR, formatWeight } from '../utils/format';
import { BillHistory } from './BillHistory';
import { InvoiceAttachmentPanel } from './InvoiceAttachment';

interface Props {
  purchase: Purchase;
  canEdit: boolean;
  /** Why an Admin cannot edit it (shown as a note), or null. */
  editBlocker: string | null;
  canAttach: boolean;
  canSeeHistory: boolean;
  onBack: () => void;
  onEdit: () => void;
}

const STATUS_LABEL: Record<Purchase['status'], string> = { draft: 'Draft', completed: 'Completed', reversed: 'Reversed' };

/** Read-only purchase: supplier, every line with serials, taxes, payments and totals. */
export const PurchaseView: React.FC<Props> = ({ purchase: p, canEdit, editBlocker, canAttach, canSeeHistory, onBack, onEdit }) => {
  const { db } = useStore();
  const supplier = db.suppliers.find((s) => s.id === p.supplier_id);
  const items = db.purchase_items.filter((i) => i.purchase_id === p.id);
  const payments = db.payments.filter((x) => x.reference_type === 'purchase' && x.reference_id === p.id);
  const units = db.stock_items.filter((s) => s.purchase_id === p.id);
  const storeName = (id: string | null) => db.stores.find((s) => s.id === id)?.name || '—';
  const th = 'px-3 py-2.5 text-xs font-semibold text-slate-600';
  const td = 'px-3 py-2.5 text-sm';

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="text-sm font-semibold text-[#B4780C] hover:underline">
          ← Back to all purchases
        </button>
        <div className="flex items-center gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={onEdit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C88A12] px-4 py-2 text-sm font-semibold text-white hover:bg-[#AE750B]"
            >
              <Pencil className="h-4 w-4" /> Edit Purchase
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Print
          </button>
        </div>
      </div>
      {editBlocker && p.status !== 'draft' && (
        <p className="no-print rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-600">{editBlocker}</p>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">Purchase {p.purchase_number}</h2>
            <p className="mt-1 text-sm text-slate-600">
              {formatDateDisplay(p.purchase_date)} · {STATUS_LABEL[p.status]}
              {p.status === 'reversed' && p.reversal_reason ? ` (${p.reversal_reason})` : ''}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Recorded by {p.created_by || '—'} · last changed {formatDateTimeDisplay(p.updated_at)}
            </p>
          </div>
          <div className="text-sm">
            <div className="font-semibold text-slate-900">{supplier?.name || 'Supplier'}</div>
            {supplier?.gstin && <div className="font-mono-num text-xs text-slate-600">GSTIN {supplier.gstin}</div>}
            {supplier?.contact_number && <div className="text-xs text-slate-600">{supplier.contact_number}</div>}
            {supplier?.address && <div className="max-w-xs text-xs text-slate-600">{supplier.address}</div>}
            <div className="mt-1 font-mono-num text-xs text-slate-700">Supplier invoice: {p.supplier_invoice_number}</div>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className={th}>#</th>
                <th className={th}>Product</th>
                <th className={`${th} text-right`}>Qty</th>
                <th className={`${th} text-right`}>Unit wt</th>
                <th className={th}>Purity</th>
                <th className={`${th} text-right`}>Rate / g</th>
                <th className={`${th} text-right`}>Making</th>
                <th className={`${th} text-right`}>Discount</th>
                <th className={`${th} text-right`}>Taxable</th>
                <th className={`${th} text-right`}>GST</th>
                <th className={`${th} text-right`}>Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((it, idx) => {
                const product = db.products.find((x) => x.id === it.product_id);
                return (
                  <tr key={it.id} className="align-top">
                    <td className={`${td} text-slate-500`}>{idx + 1}</td>
                    <td className={`${td} min-w-[220px]`}>
                      <div className="font-semibold text-slate-900">{product?.name || it.product_id}</div>
                      <div className="text-xs text-slate-500">{product?.sku_code} · HSN {product?.hsn_code}</div>
                      {it.serial_numbers.length > 0 && (
                        <div className="mt-1 font-mono-num text-xs text-slate-600">Serials: {it.serial_numbers.join(', ')}</div>
                      )}
                    </td>
                    <td className={`${td} text-right font-mono-num`}>{it.quantity}</td>
                    <td className={`${td} text-right font-mono-num`}>{formatWeight(it.weight_grams)}</td>
                    <td className={td}>
                      {product?.metal} {product?.purity}
                    </td>
                    <td className={`${td} text-right font-mono-num`}>{formatINR(it.rate_per_gram)}</td>
                    <td className={`${td} text-right font-mono-num`}>{formatINR(it.making_charges)}</td>
                    <td className={`${td} text-right font-mono-num`}>{formatINR(it.discount)}</td>
                    <td className={`${td} text-right font-mono-num`}>{formatINR(it.taxable_amount)}</td>
                    <td className={`${td} text-right font-mono-num`}>
                      {formatINR(it.gst_amount)} <span className="text-xs text-slate-500">({it.gst_rate}%)</span>
                    </td>
                    <td className={`${td} text-right font-mono-num font-semibold`}>{formatINR(it.total_amount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Payments</h3>
            {payments.length === 0 ? (
              <p className="mt-1 text-sm text-slate-500">No payment recorded.</p>
            ) : (
              <ul className="mt-1 divide-y divide-slate-100 text-sm">
                {payments.map((x) => (
                  <li key={x.id} className="flex justify-between gap-3 py-1.5">
                    <span>
                      {formatDateDisplay(x.payment_date)} · {x.mode}
                      {x.reference_no ? ` · ${x.reference_no}` : ''}
                      <span className="block text-xs text-slate-500">{x.notes}</span>
                    </span>
                    <span className="font-mono-num font-semibold">{formatINR(x.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            {units.length > 0 && (
              <p className="mt-3 text-xs text-slate-500">
                {units.length} stock unit(s): {units.filter((u) => u.status === 'Available').length} available,{' '}
                {units.filter((u) => u.status === 'Sold').length} sold · received into {storeName(units[0].store_id)}
              </p>
            )}
            {p.notes && <p className="mt-3 text-sm text-slate-700">Notes: {p.notes}</p>}
            {p.attachment_data_url && (
              <a
                href={p.attachment_data_url}
                download={p.attachment_name || 'supplier-invoice'}
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-[#B47A0E] hover:underline"
              >
                <FileText className="h-4 w-4" /> Earlier attached file: {p.attachment_name || 'download'}
              </a>
            )}
          </div>
          <div className="space-y-1.5 rounded-lg bg-slate-50 p-4 text-sm">
            {[
              ['Subtotal', p.subtotal],
              ['Discount', -p.discount_total],
              ['Taxable amount', p.taxable_amount],
              ...(p.tax_mode === 'IGST'
                ? [[`IGST (${p.gst_rate}%)`, p.igst_amount]]
                : [
                    [`CGST (${p.gst_rate / 2}%)`, p.cgst_amount],
                    [`SGST (${p.gst_rate / 2}%)`, p.sgst_amount],
                  ]),
            ].map(([label, value]) => (
              <div key={String(label)} className="flex justify-between">
                <span className="text-slate-600">{label}</span>
                <span className="font-mono-num">{formatINR(Number(value))}</span>
              </div>
            ))}
            <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold">
              <span>Grand total</span>
              <span className="font-mono-num">{formatINR(p.grand_total)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Paid ({p.payment_mode})</span>
              <span className="font-mono-num">{formatINR(p.amount_paid)}</span>
            </div>
            <div className="flex justify-between font-semibold">
              <span>Balance due</span>
              <span className={`font-mono-num ${p.balance_due > 0 ? 'text-rose-700' : ''}`}>{formatINR(p.balance_due)}</span>
            </div>
          </div>
        </div>
      </section>

      {p.status !== 'draft' && (
        <InvoiceAttachmentPanel ownerType="purchase" ownerId={p.id} billNumber={p.purchase_number} canEdit={canAttach} />
      )}
      {canSeeHistory && <BillHistory entityType="purchase" entityId={p.id} />}
    </div>
  );
};
