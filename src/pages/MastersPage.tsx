import React, { useMemo, useState } from 'react';
import { Pencil, Plus, Save, Warehouse, X } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { Store } from '../types/database';

type MasterTab = 'stores';

const inputCls =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-[#C88A12]';

/** Masters: lists that other screens pick from. Stores today; more masters can be added as tabs. */
export const MastersPage: React.FC = () => {
  const { db, saveStore, allowed } = useStore();
  const canManage = allowed('stores.manage');
  const [tab, setTab] = useState<MasterTab>('stores');
  const [editing, setEditing] = useState<Partial<Store> | null>(null);
  const [error, setError] = useState('');
  const [showInactive, setShowInactive] = useState(true);

  const unitsByStore = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of db.stock_items) {
      if (s.status === 'Available' && s.store_id) m.set(s.store_id, (m.get(s.store_id) || 0) + 1);
    }
    return m;
  }, [db.stock_items]);

  const stores = db.stores.filter((st) => showInactive || st.active);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setError('');
    const res = saveStore({
      id: editing.id,
      code: editing.code || '',
      name: editing.name || '',
      address: editing.address || '',
      active: editing.active ?? true,
    });
    if (!res.ok) setError(res.error || 'Could not save the store.');
    else setEditing(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-xl bg-slate-200/80 p-1">
          <button
            type="button"
            onClick={() => setTab('stores')}
            className={`rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap ${
              tab === 'stores' ? 'bg-[#0F172A] text-white shadow-xs' : 'text-slate-600 hover:text-slate-950'
            }`}
          >
            Stores
          </button>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => {
              setError('');
              setEditing({ code: '', name: '', address: '', active: true });
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C88A12] px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-[#AE750B]"
          >
            <Plus className="h-4 w-4" /> New Store
          </button>
        )}
      </div>

      {editing && (
        <form onSubmit={submit} className="rounded-xl border border-amber-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-slate-900">{editing.id ? 'Edit Store' : 'New Store'}</h2>
            <button type="button" onClick={() => setEditing(null)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-900" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700">Code *</label>
              <input
                required
                value={editing.code || ''}
                onChange={(e) => setEditing({ ...editing, code: e.target.value.toUpperCase() })}
                placeholder="e.g. MAIN"
                className={`${inputCls} font-mono-num uppercase`}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Name *</label>
              <input required value={editing.name || ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Main Store" className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700">Address</label>
              <input value={editing.address || ''} onChange={(e) => setEditing({ ...editing, address: e.target.value })} className={inputCls} />
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={editing.active ?? true} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} className="accent-[#C88A12]" />
              Active (inactive stores cannot receive stock)
            </label>
            <button type="submit" className="inline-flex items-center gap-2 rounded-lg bg-[#C88A12] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#AE750B]">
              <Save className="h-4 w-4" /> Save Store
            </button>
          </div>
          {error && <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">{error}</p>}
        </form>
      )}

      <div className="rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2">
            <Warehouse className="h-4 w-4 text-[#C88A12]" />
            <h2 className="font-display text-base font-bold text-slate-900">Stores</h2>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="accent-[#C88A12]" />
            Show inactive
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-6 py-3.5">Code</th>
                <th className="px-4 py-3.5">Name</th>
                <th className="px-4 py-3.5">Address</th>
                <th className="px-4 py-3.5 text-right">Available Units</th>
                <th className="px-4 py-3.5">Status</th>
                {canManage && <th className="px-6 py-3.5 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stores.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-sm text-slate-500">
                    No stores yet.
                  </td>
                </tr>
              ) : (
                stores.map((st) => (
                  <tr key={st.id} className="hover:bg-amber-50/30">
                    <td className="px-6 py-3.5 font-mono-num text-xs font-semibold text-slate-700">{st.code}</td>
                    <td className="px-4 py-3.5 font-semibold text-slate-900">{st.name}</td>
                    <td className="px-4 py-3.5 text-slate-600">{st.address || '—'}</td>
                    <td className="px-4 py-3.5 text-right font-mono-num font-semibold text-slate-900">{unitsByStore.get(st.id) || 0}</td>
                    <td className="px-4 py-3.5 text-xs font-semibold">
                      <span className={st.active ? 'text-emerald-700' : 'text-slate-400'}>{st.active ? 'Active' : 'Inactive'}</span>
                    </td>
                    {canManage && (
                      <td className="px-6 py-3.5 text-right text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setError('');
                            setEditing(st);
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-[#B4780C] hover:underline"
                        >
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
