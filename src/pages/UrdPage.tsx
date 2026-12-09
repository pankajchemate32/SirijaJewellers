import React, { useMemo, useState } from 'react';
import { Pagination, usePagination } from '../components/Pagination';
import { Ban, Coins, Eye, Plus, Printer, Search, Trash2, UserPlus, X } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useStore } from '../context/StoreContext';
import { customerUrdBalance, remainingOnBill, urdLineAmount, urdUseState, UrdUseState, usedOnBill } from '../lib/urd';
import { UrdBill } from '../types/database';
import { formatDateDisplay, formatDateTimeDisplay, formatINR, formatINRCompact, round2, todayISO } from '../utils/format';

const inputCls =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-[#C88A12]';

const STATE_LABEL: Record<UrdUseState, string> = {
  open: 'Open',
  partly_used: 'Partly used',
  fully_used: 'Fully used',
  cancelled: 'Cancelled',
};
const STATE_CLS: Record<UrdUseState, string> = {
  open: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  partly_used: 'bg-amber-50 text-amber-800 ring-amber-200',
  fully_used: 'bg-slate-100 text-slate-600 ring-slate-200',
  cancelled: 'bg-rose-50 text-rose-700 ring-rose-200',
};

interface LineDraft {
  key: string;
  description: string;
  gross_weight: string;
  net_weight: string;
  purity: string;
  rate_per_gram: string;
  amount: string; // '' = net x rate x tunch %
}

const newLine = (rate: number): LineDraft => ({
  key: `l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
  description: '',
  gross_weight: '',
  net_weight: '',
  purity: '',
  rate_per_gram: rate ? String(rate) : '',
  amount: '',
});

const autoAmount = (l: LineDraft) =>
  urdLineAmount(parseFloat(l.net_weight) || 0, parseFloat(l.rate_per_gram) || 0, l.purity);

const lineAmount = (l: LineDraft) => (l.amount.trim() !== '' ? Math.round(parseFloat(l.amount) || 0) : autoAmount(l));

/** URD (old gold) bills: create, list, view / print, and see where each bill's value was used. */
export const UrdPage: React.FC = () => {
  const { db, saveUrdBill, cancelUrdBill, saveCustomer, allowed, notify, waitForSave, isCloudMode, getLatestRate } = useStore();
  const [mode, setMode] = useState<'list' | 'form'>('list');
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<'ALL' | UrdUseState>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<UrdBill | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Form
  const [customerId, setCustomerId] = useState('');
  const [customerQuery, setCustomerQuery] = useState('');
  const [urdDate, setUrdDate] = useState(todayISO());
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [newCust, setNewCust] = useState<{ name: string; mobile: string; address: string } | null>(null);

  // Fine gold (999.9) rate; the tunch % on each line brings it down to the item's purity.
  const defaultRate = round2(getLatestRate('Gold'));

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return db.urd_bills
      .map((b) => ({ bill: b, state: urdUseState(b, db.urd_adjustments), used: usedOnBill(b.id, db.urd_adjustments) }))
      .filter(({ bill, state }) => {
        if (stateFilter !== 'ALL' && state !== stateFilter) return false;
        if (fromDate && bill.urd_date < fromDate) return false;
        if (toDate && bill.urd_date > toDate) return false;
        if (!q) return true;
        return (
          bill.urd_number.toLowerCase().includes(q) ||
          bill.customer_name.toLowerCase().includes(q) ||
          bill.customer_mobile.includes(q)
        );
      })
      .sort((a, b) => b.bill.urd_date.localeCompare(a.bill.urd_date) || b.bill.created_at.localeCompare(a.bill.created_at));
  }, [db.urd_bills, db.urd_adjustments, query, stateFilter, fromDate, toDate]);
  const urdPager = usePagination(rows);

  const totals = useMemo(() => {
    const active = db.urd_bills.filter((b) => b.status === 'active');
    const value = active.reduce((s, b) => s + b.total_amount, 0);
    const used = db.urd_adjustments.reduce((s, a) => s + a.amount, 0);
    return { count: active.length, value: round2(value), used: round2(used), open: round2(value - used) };
  }, [db.urd_bills, db.urd_adjustments]);

  const customerMatches = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (!q) return [];
    return db.customers.filter((c) => c.name.toLowerCase().includes(q) || c.mobile.includes(q)).slice(0, 8);
  }, [db.customers, customerQuery]);
  const selectedCustomer = db.customers.find((c) => c.id === customerId);

  const openForm = () => {
    setCustomerId('');
    setCustomerQuery('');
    setUrdDate(todayISO());
    setNotes('');
    setLines([newLine(defaultRate)]);
    setFormError('');
    setNewCust(null);
    setMode('form');
  };

  const formTotal = round2(lines.reduce((s, l) => s + lineAmount(l), 0));

  const submit = async () => {
    if (saving) return;
    setFormError('');
    const res = saveUrdBill({
      customer_id: customerId,
      urd_date: urdDate,
      notes,
      items: lines.map((l) => ({
        description: l.description,
        gross_weight: parseFloat(l.gross_weight) || 0,
        net_weight: parseFloat(l.net_weight) || 0,
        purity: l.purity,
        rate_per_gram: parseFloat(l.rate_per_gram) || 0,
        amount: l.amount.trim() !== '' ? parseFloat(l.amount) || 0 : undefined,
      })),
    });
    if (!res.ok || !res.bill) {
      setFormError(res.error || 'Could not save the URD bill.');
      return;
    }
    if (isCloudMode) {
      setSaving(true);
      const ok = await waitForSave();
      setSaving(false);
      if (!ok) return; // the error dialog explains; the form stays filled
      notify('success', `URD bill ${res.bill.urd_number} saved.`);
    }
    setMode('list');
    setViewingId(res.bill.id);
  };

  const viewing = viewingId ? db.urd_bills.find((b) => b.id === viewingId) : undefined;

  if (mode === 'form') {
    return (
      <div className="space-y-5 rounded-xl border border-slate-200/90 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">New URD (Old Gold) Bill</h2>
            <p className="text-xs text-slate-500">
              Old gold bought from or exchanged by a customer. Its value becomes the customer's URD balance, which can pay sales bills.
            </p>
          </div>
          <button type="button" onClick={() => setMode('list')} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Cancel
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700">Customer *</label>
            {selectedCustomer ? (
              <div className="mt-1 flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/60 px-3.5 py-2.5">
                <div>
                  <div className="font-semibold text-slate-900">{selectedCustomer.name}</div>
                  <div className="text-xs text-slate-600">
                    {selectedCustomer.mobile} · current URD balance{' '}
                    <strong>{formatINR(customerUrdBalance(selectedCustomer.id, db.urd_bills, db.urd_adjustments))}</strong>
                  </div>
                </div>
                <button type="button" onClick={() => setCustomerId('')} className="text-xs font-semibold text-[#B4780C] hover:underline">
                  Change
                </button>
              </div>
            ) : newCust ? (
              <div className="mt-1 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                <input placeholder="Name *" value={newCust.name} onChange={(e) => setNewCust({ ...newCust, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input placeholder="Mobile *" value={newCust.mobile} onChange={(e) => setNewCust({ ...newCust, mobile: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input placeholder="Address *" value={newCust.address} onChange={(e) => setNewCust({ ...newCust, address: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <div className="flex gap-2 sm:col-span-3">
                  <button
                    type="button"
                    onClick={() => {
                      const r = saveCustomer({ name: newCust.name, mobile: newCust.mobile, address: newCust.address, gstin: '', pan: '' });
                      if (!r.ok || !r.customer) setFormError(r.error || 'Could not add the customer.');
                      else {
                        setCustomerId(r.customer.id);
                        setNewCust(null);
                        setFormError('');
                      }
                    }}
                    className="rounded-lg bg-[#C88A12] px-4 py-2 text-xs font-semibold text-white hover:bg-[#AE750B]"
                  >
                    Save Customer
                  </button>
                  <button type="button" onClick={() => setNewCust(null)} className="text-xs text-slate-500 hover:text-slate-900">
                    Back to search
                  </button>
                </div>
              </div>
            ) : (
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 mt-0.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={customerQuery}
                  onChange={(e) => setCustomerQuery(e.target.value)}
                  placeholder="Search customer by name or mobile…"
                  className={`${inputCls} pl-9`}
                />
                {customerQuery.trim() && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
                    {customerMatches.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setCustomerId(c.id);
                          setCustomerQuery('');
                        }}
                        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-sm hover:bg-amber-50"
                      >
                        <span className="font-medium text-slate-900">{c.name}</span>
                        <span className="font-mono-num text-xs text-slate-500">{c.mobile}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setNewCust({ name: customerQuery.trim(), mobile: '', address: '' })}
                      className="flex w-full items-center gap-2 border-t border-slate-100 px-3.5 py-2.5 text-left text-sm font-semibold text-[#B4780C] hover:bg-amber-50"
                    >
                      <UserPlus className="h-4 w-4" /> Add new customer
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">URD Date *</label>
            <input type="date" value={urdDate} onChange={(e) => setUrdDate(e.target.value)} className={`${inputCls} font-mono-num`} />
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Old Gold Items</h3>
            <button type="button" onClick={() => setLines((p) => [...p, newLine(defaultRate)])} className="inline-flex items-center gap-1 text-xs font-semibold text-[#B4780C] hover:underline">
              <Plus className="h-3.5 w-3.5" /> Add item
            </button>
          </div>
          {lines.map((l, idx) => {
            const set = (patch: Partial<LineDraft>) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, ...patch } : x)));
            return (
              <div key={l.key} className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 sm:grid-cols-4 lg:grid-cols-8">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">Item #{idx + 1} description *</label>
                  <input value={l.description} onChange={(e) => set({ description: e.target.value })} placeholder="e.g. Old chain" className={inputCls} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Gross wt (g) *</label>
                  <input type="number" min={0} step="0.001" value={l.gross_weight} onChange={(e) => set({ gross_weight: e.target.value })} className={`${inputCls} font-mono-num`} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Net wt (g) *</label>
                  <input type="number" min={0} step="0.001" value={l.net_weight} onChange={(e) => set({ net_weight: e.target.value })} className={`${inputCls} font-mono-num`} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Purity (%)</label>
                  <input
                    value={l.purity}
                    onChange={(e) => set({ purity: e.target.value })}
                    placeholder="e.g. 91.6"
                    title="Fine gold % (tunch). 916 or 22K also work."
                    className={`${inputCls} font-mono-num`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Fine rate / g (₹) *</label>
                  <input type="number" min={0} step="0.01" value={l.rate_per_gram} onChange={(e) => set({ rate_per_gram: e.target.value })} className={`${inputCls} font-mono-num`} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Amount (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={l.amount !== '' ? l.amount : autoAmount(l) || ''}
                    onChange={(e) => set({ amount: e.target.value === String(autoAmount(l)) ? '' : e.target.value })}
                    title="Net weight x rate x purity %, rounded to the rupee. Type a figure to change it; clear it to go back to the calculation."
                    className={`${inputCls} font-mono-num`}
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    {l.amount !== '' ? (
                      <button type="button" onClick={() => set({ amount: '' })} className="font-semibold text-[#B4780C] hover:underline">
                        Use calculated
                      </button>
                    ) : (
                      'Net wt × rate × purity %, rounded'
                    )}
                  </p>
                </div>
                <div className="flex items-end justify-end">
                  {lines.length > 1 && (
                    <button type="button" onClick={() => setLines((p) => p.filter((x) => x.key !== l.key))} className="rounded p-2 text-slate-400 hover:bg-slate-100 hover:text-rose-600" aria-label="Remove item">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 pt-4">
          <div className="w-full max-w-lg">
            <label className="block text-xs font-semibold text-slate-700">Notes</label>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional (e.g. exchanged against new bangle)" className={inputCls} />
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500">URD bill total</div>
            <div className="font-mono-num text-2xl font-bold text-slate-900">{formatINR(formTotal)}</div>
          </div>
        </div>
        {formError && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">{formError}</div>}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={submit}
            disabled={saving}
            className="rounded-lg bg-[#C88A12] px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#AE750B] disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save URD Bill'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="no-print grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200/90 bg-white p-5">
          <div className="text-sm font-medium text-slate-600">Active URD Bills</div>
          <div className="mt-2 font-mono-num text-2xl font-bold text-slate-900">{totals.count}</div>
          <div className="mt-1 text-xs text-slate-500">Total value {formatINR(totals.value)}</div>
        </div>
        <div className="rounded-xl border border-amber-200/80 bg-amber-50/45 p-5">
          <div className="text-sm font-semibold text-amber-900">Unused URD Balance</div>
          <div className="mt-2 font-mono-num text-2xl font-bold text-amber-900">{formatINR(totals.open)}</div>
          <div className="mt-1 text-xs text-amber-800/80">Available to adjust on sales bills</div>
        </div>
        <div className="rounded-xl border border-slate-200/90 bg-white p-5">
          <div className="text-sm font-medium text-slate-600">Adjusted on Sales Bills</div>
          <div className="mt-2 font-mono-num text-2xl font-bold text-slate-900">{formatINR(totals.used)}</div>
          <div className="mt-1 text-xs text-slate-500">{db.urd_adjustments.length} adjustment(s)</div>
        </div>
      </div>

      <div className="no-print rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search URD no., customer or mobile…"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 py-2.5 pl-10 pr-3 text-sm outline-none focus:border-[#C88A12] focus:bg-white"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value as 'ALL' | UrdUseState)} className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm">
              <option value="ALL">All bills</option>
              <option value="open">Open</option>
              <option value="partly_used">Partly used</option>
              <option value="fully_used">Fully used</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} aria-label="From date" className="rounded-lg border border-slate-300 px-3 py-2 font-mono-num text-sm" />
            <span className="text-xs text-slate-400">to</span>
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} aria-label="To date" className="rounded-lg border border-slate-300 px-3 py-2 font-mono-num text-sm" />
            {allowed('urd.create') && (
              <button type="button" onClick={openForm} className="inline-flex items-center gap-2 rounded-lg bg-[#C88A12] px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-[#AE750B]">
                <Plus className="h-4 w-4" /> New URD Bill
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-5 py-3.5">URD No. / Date</th>
                <th className="px-4 py-3.5">Customer</th>
                <th className="px-4 py-3.5 text-right">Value</th>
                <th className="px-4 py-3.5 text-right">Used</th>
                <th className="px-4 py-3.5 text-right">Remaining</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center text-sm text-slate-500">
                    <Coins className="mx-auto mb-2 h-6 w-6 text-slate-300" />
                    No URD bills match.
                  </td>
                </tr>
              ) : (
                urdPager.pageItems.map(({ bill, state, used }) => (
                  <tr key={bill.id} className="hover:bg-amber-50/30">
                    <td className="px-5 py-3.5">
                      <div className="font-mono-num font-semibold text-slate-900">{bill.urd_number}</div>
                      <div className="text-xs text-slate-500">{formatDateDisplay(bill.urd_date)}</div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-medium text-slate-900">{bill.customer_name}</div>
                      <div className="font-mono-num text-xs text-slate-500">{bill.customer_mobile}</div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono-num font-semibold">{formatINRCompact(bill.total_amount)}</td>
                    <td className="px-4 py-3.5 text-right font-mono-num text-slate-600">{formatINR(used)}</td>
                    <td className="px-4 py-3.5 text-right font-mono-num font-semibold text-amber-800">{formatINR(remainingOnBill(bill, db.urd_adjustments))}</td>
                    <td className="px-4 py-3.5">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${STATE_CLS[state]}`}>{STATE_LABEL[state]}</span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <button type="button" onClick={() => setViewingId(bill.id)} className="inline-flex items-center gap-1 text-xs font-semibold text-[#B4780C] hover:underline">
                        <Eye className="h-3.5 w-3.5" /> View / Print
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <Pagination pager={urdPager} className="border-t border-slate-100" />
        </div>
      </div>

      {viewing && (
        <UrdBillView
          bill={viewing}
          onClose={() => setViewingId(null)}
          onCancel={allowed('urd.cancel') && viewing.status === 'active' && usedOnBill(viewing.id, db.urd_adjustments) === 0 ? () => setCancelling(viewing) : undefined}
        />
      )}

      <ConfirmDialog
        open={!!cancelling}
        title={`Cancel URD bill ${cancelling?.urd_number || ''}?`}
        description="The bill stays on record as cancelled and its value is removed from the customer's URD balance. Only bills that have not been used on a sales bill can be cancelled."
        confirmLabel="Cancel URD Bill"
        danger
        onCancel={() => setCancelling(null)}
        onConfirm={() => {
          if (!cancelling) return;
          const res = cancelUrdBill(cancelling.id, cancelReason);
          if (!res.ok) notify('error', res.error || 'Could not cancel.');
          else {
            setCancelling(null);
            setCancelReason('');
          }
        }}
      >
        <div>
          <label className="block text-xs font-semibold text-slate-700">Reason *</label>
          <input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} className={inputCls} placeholder="e.g. Entered by mistake" />
        </div>
      </ConfirmDialog>
    </div>
  );
};

/** Printable URD bill with the list of sales bills that used it. */
const UrdBillView: React.FC<{ bill: UrdBill; onClose: () => void; onCancel?: () => void }> = ({ bill, onClose, onCancel }) => {
  const { db } = useStore();
  const shop = db.shop_settings;
  const items = db.urd_bill_items.filter((i) => i.urd_bill_id === bill.id);
  const adjustments = db.urd_adjustments.filter((a) => a.urd_bill_id === bill.id);
  const saleById = new Map(db.sales.map((s) => [s.id, s]));
  const customer = db.customers.find((c) => c.id === bill.customer_id);
  const state = urdUseState(bill, db.urd_adjustments);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/40 px-4 py-8 print:static print:bg-white print:p-0">
      <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl print:max-w-none print:rounded-none print:shadow-none">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-6 py-3">
          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${STATE_CLS[state]}`}>{STATE_LABEL[state]}</span>
          <div className="flex items-center gap-2">
            {onCancel && (
              <button type="button" onClick={onCancel} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100">
                <Ban className="h-3.5 w-3.5" /> Cancel bill
              </button>
            )}
            <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#C88A12] px-4 py-2 text-xs font-semibold text-white hover:bg-[#AE750B]">
              <Printer className="h-3.5 w-3.5" /> Print / Save PDF
            </button>
            <button type="button" onClick={onClose} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-900" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="p-8 text-sm text-slate-800">
          <div className="flex items-start justify-between gap-6 border-b border-slate-200 pb-5">
            <div className="flex items-start gap-3">
              {shop.logo_data_url && <img src={shop.logo_data_url} alt="" className="h-14 w-14 object-contain" />}
              <div>
                <div className="font-display text-xl font-bold text-slate-900">{shop.shop_name}</div>
                <div className="text-xs text-slate-600">{shop.address}</div>
                <div className="text-xs text-slate-600">
                  {shop.phone}
                  {shop.gstin ? ` · GSTIN ${shop.gstin}` : ''}
                </div>
              </div>
            </div>
            <div className="text-right">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#8A5E0B]">URD Purchase (Old Gold)</div>
              <div className="font-mono-num text-lg font-bold text-slate-900">{bill.urd_number}</div>
              <div className="text-xs text-slate-600">{formatDateDisplay(bill.urd_date)}</div>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 text-xs">
            <div>
              <div className="font-semibold uppercase tracking-wide text-slate-500">Received from</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">{bill.customer_name}</div>
              <div>{bill.customer_mobile}</div>
              {customer?.address && <div>{customer.address}</div>}
              {customer?.pan && <div>PAN {customer.pan}</div>}
            </div>
          </div>

          <table className="mt-5 w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-y border-slate-300 bg-slate-50 font-semibold text-slate-600">
                <th className="px-2 py-2">#</th>
                <th className="px-2 py-2">Description</th>
                <th className="px-2 py-2 text-right">Gross wt (g)</th>
                <th className="px-2 py-2 text-right">Net wt (g)</th>
                <th className="px-2 py-2">Purity (%)</th>
                <th className="px-2 py-2 text-right">Rate / g</th>
                <th className="px-2 py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((it, i) => (
                <tr key={it.id}>
                  <td className="px-2 py-2">{i + 1}</td>
                  <td className="px-2 py-2 font-medium text-slate-900">{it.description}</td>
                  <td className="px-2 py-2 text-right font-mono-num">{it.gross_weight.toFixed(3)}</td>
                  <td className="px-2 py-2 text-right font-mono-num">{it.net_weight.toFixed(3)}</td>
                  <td className="px-2 py-2">{it.purity}</td>
                  <td className="px-2 py-2 text-right font-mono-num">{formatINR(it.rate_per_gram)}</td>
                  <td className="px-2 py-2 text-right font-mono-num font-semibold">{formatINRCompact(it.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-300">
                <td colSpan={6} className="px-2 py-2 text-right font-semibold">Total value</td>
                <td className="px-2 py-2 text-right font-mono-num text-sm font-bold text-slate-900">{formatINRCompact(bill.total_amount)}</td>
              </tr>
            </tfoot>
          </table>

          {bill.notes && <p className="mt-3 text-xs text-slate-600">Note: {bill.notes}</p>}
          {bill.status === 'cancelled' && (
            <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              Cancelled{bill.cancel_reason ? `: ${bill.cancel_reason}` : ''}
            </p>
          )}

          <div className="mt-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Used on sales bills</div>
            {adjustments.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">Not used yet.</p>
            ) : (
              <table className="mt-2 w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5">Invoice</th>
                    <th className="py-1.5">Date</th>
                    <th className="py-1.5 text-right">Amount used</th>
                  </tr>
                </thead>
                <tbody>
                  {adjustments.map((a) => {
                    const sale = saleById.get(a.sale_id);
                    return (
                      <tr key={a.id} className="border-b border-slate-100">
                        <td className="py-1.5 font-mono-num font-semibold">{sale?.invoice_number || a.sale_id}</td>
                        <td className="py-1.5">{sale ? formatDateDisplay(sale.sale_date) : formatDateTimeDisplay(a.created_at)}</td>
                        <td className="py-1.5 text-right font-mono-num">{formatINR(a.amount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <div className="mt-2 text-right text-xs">
              Remaining value: <strong className="font-mono-num text-sm">{formatINR(remainingOnBill(bill, db.urd_adjustments))}</strong>
            </div>
          </div>

          <div className="mt-12 grid grid-cols-2 gap-8 text-center text-xs text-slate-500">
            <div className="border-t border-slate-300 pt-2">Customer signature</div>
            <div className="border-t border-slate-300 pt-2">For {shop.shop_name}</div>
          </div>
        </div>
      </div>
    </div>
  );
};
