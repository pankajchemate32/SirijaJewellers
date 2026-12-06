import React, { useCallback, useEffect, useState } from 'react';
import { Building, Loader2, LogOut, Pencil, Plus, Save, ShieldCheck, UserPlus, X } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { TenantSummary } from '../lib/cloud';

const inputCls =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-[#C88A12]';

/**
 * Platform owner's area: the tenants (shops) using this white-label app.
 * Only the Super Admin reaches this screen, and the database refuses these
 * actions for anybody else. The Super Admin does not see shops' business data.
 */
export const SuperAdminPage: React.FC = () => {
  const { tenantAdmin, logout, superAdminEmail, isCloudMode } = useStore();
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ id?: string; code: string; name: string; active: boolean } | null>(null);
  const [adminFor, setAdminFor] = useState<TenantSummary | null>(null);
  const [adminForm, setAdminForm] = useState({ name: '', email: '', pin: '' });
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setTenants(await tenantAdmin.listTenants());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const saveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    setError('');
    const res = await tenantAdmin.saveTenant(editing);
    setBusy(false);
    if (!res.ok) setError(res.error || 'Could not save the tenant.');
    else {
      setInfo(`Tenant ${editing.name} saved.`);
      setEditing(null);
      refresh();
    }
  };

  const addAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminFor) return;
    setBusy(true);
    setError('');
    const res = await tenantAdmin.addTenantAdmin(adminFor.id, adminForm.name, adminForm.email, adminForm.pin);
    setBusy(false);
    if (!res.ok) setError(res.error || 'Could not add the Admin.');
    else {
      setInfo(
        isCloudMode
          ? `${adminForm.email} added as Admin of ${adminFor.name}. They open the app, choose "First time here? Set your password" with this email, and are signed in straight away (no confirmation email).`
          : `${adminForm.email} added as Admin of ${adminFor.name}. They sign in with this email and PIN.`
      );
      setAdminFor(null);
      setAdminForm({ name: '', email: '', pin: '' });
      refresh();
    }
  };

  return (
    <div className="min-h-screen bg-[#F3F5F8]">
      <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#0F172A] text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="font-display text-lg font-bold text-slate-900">Tenant Management</div>
            <div className="text-xs text-slate-500">Super Admin · {superAdminEmail}</div>
          </div>
        </div>
        <button type="button" onClick={logout} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-6 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-2xl text-sm text-slate-600">
            Each tenant is one jewellery business with its own data, settings, branding and users. Create a tenant, then add its
            first Admin; that Admin manages the shop's own users.
          </p>
          <button
            type="button"
            onClick={() => setEditing({ code: '', name: '', active: true })}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C88A12] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#AE750B]"
          >
            <Plus className="h-4 w-4" /> New Tenant
          </button>
        </div>

        {info && (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            <span>{info}</span>
            <button type="button" onClick={() => setInfo('')} aria-label="Dismiss">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}

        {editing && (
          <form onSubmit={saveTenant} className="rounded-xl border border-amber-200 bg-white p-5">
            <h2 className="font-display text-base font-bold text-slate-900">{editing.id ? 'Edit Tenant' : 'New Tenant'}</h2>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Code *</label>
                <input required value={editing.code} onChange={(e) => setEditing({ ...editing, code: e.target.value.toUpperCase() })} placeholder="e.g. SERIJA" className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Business name *</label>
                <input required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className={inputCls} />
              </div>
              <label className="mt-6 inline-flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} className="accent-[#C88A12]" />
                Active (inactive tenants cannot sign in)
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#C88A12] px-5 py-2 text-sm font-semibold text-white hover:bg-[#AE750B] disabled:opacity-60">
                <Save className="h-4 w-4" /> Save Tenant
              </button>
            </div>
          </form>
        )}

        {adminFor && (
          <form onSubmit={addAdmin} className="rounded-xl border border-amber-200 bg-white p-5">
            <h2 className="font-display text-base font-bold text-slate-900">Add Admin to {adminFor.name}</h2>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Name *</label>
                <input required value={adminForm.name} onChange={(e) => setAdminForm({ ...adminForm, name: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Email *</label>
                <input required type="email" value={adminForm.email} onChange={(e) => setAdminForm({ ...adminForm, email: e.target.value })} className={inputCls} />
              </div>
              {isCloudMode ? (
                <p className="mt-6 text-xs text-slate-500">They set their own password with "First time here? Set your password" using this email.</p>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">PIN (Local Mode) *</label>
                  <input required minLength={4} value={adminForm.pin} onChange={(e) => setAdminForm({ ...adminForm, pin: e.target.value })} className={`${inputCls} font-mono-num`} />
                </div>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setAdminFor(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#C88A12] px-5 py-2 text-sm font-semibold text-white hover:bg-[#AE750B] disabled:opacity-60">
                <UserPlus className="h-4 w-4" /> Add Admin
              </button>
            </div>
          </form>
        )}

        <div className="rounded-xl border border-slate-200/90 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-200 px-6 py-4">
            <Building className="h-4 w-4 text-[#C88A12]" />
            <h2 className="font-display text-base font-bold text-slate-900">Tenants</h2>
          </div>
          {loading ? (
            <div className="flex items-center gap-2 px-6 py-10 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading tenants…
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="px-6 py-3.5">Code</th>
                    <th className="px-4 py-3.5">Business</th>
                    <th className="px-4 py-3.5">Admins</th>
                    <th className="px-4 py-3.5">Status</th>
                    <th className="px-6 py-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tenants.map((t) => (
                    <tr key={t.id}>
                      <td className="px-6 py-3.5 font-mono-num text-xs font-semibold">{t.code}</td>
                      <td className="px-4 py-3.5 font-semibold text-slate-900">{t.name}</td>
                      <td className="px-4 py-3.5 text-xs text-slate-600">
                        {t.admins.length === 0 ? (
                          <span className="font-semibold text-amber-700">No Admin yet</span>
                        ) : (
                          t.admins.map((a) => (
                            <div key={a.id}>
                              {a.name} · {a.email}
                              {!a.active && ' (inactive)'}
                            </div>
                          ))
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-semibold">
                        <span className={t.active ? 'text-emerald-700' : 'text-slate-400'}>{t.active ? 'Active' : 'Inactive'}</span>
                      </td>
                      <td className="px-6 py-3.5 text-right text-xs">
                        <button type="button" onClick={() => setEditing({ id: t.id, code: t.code, name: t.name, active: t.active })} className="mr-4 inline-flex items-center gap-1 font-semibold text-[#B4780C] hover:underline">
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAdminFor(t);
                            setAdminForm({ name: '', email: '', pin: '' });
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-[#B4780C] hover:underline"
                        >
                          <UserPlus className="h-3.5 w-3.5" /> Add Admin
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
