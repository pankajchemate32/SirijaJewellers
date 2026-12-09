import React, { useMemo, useState } from 'react';
import { Pagination, usePagination } from '../components/Pagination';
import { Download, Search } from 'lucide-react';
import { AuditEntryRow } from '../components/BillHistory';
import { useStore } from '../context/StoreContext';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS, formatAuditValue } from '../lib/audit';
import { AuditAction, AuditEntityType } from '../types/database';
import { formatDateTimeDisplay, todayISO } from '../utils/format';
import { exportReportToExcel } from '../utils/excel';

/** Admin: every create / edit / cancel / delete of sales bills, purchases and URD bills. */
export const AuditLogPage: React.FC = () => {
  const { db } = useStore();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [user, setUser] = useState('');
  const [type, setType] = useState<'' | AuditEntityType>('');
  const [action, setAction] = useState<'' | AuditAction>('');
  const [query, setQuery] = useState('');

  const users = useMemo(() => [...new Set(db.audit_logs.map((l) => l.user_name).filter(Boolean))].sort(), [db.audit_logs]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return db.audit_logs
      .filter((l) => {
        const day = l.created_at.slice(0, 10);
        if (from && day < from) return false;
        if (to && day > to) return false;
        if (user && l.user_name !== user) return false;
        if (type && l.entity_type !== type) return false;
        if (action && l.action !== action) return false;
        if (q && !l.entity_number.toLowerCase().includes(q) && !l.summary.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [db.audit_logs, from, to, user, type, action, query]);
  const auditPager = usePagination(rows, 50);

  const exportExcel = () => {
    const out: Record<string, string>[] = [];
    for (const l of rows) {
      const base = {
        When: formatDateTimeDisplay(l.created_at),
        User: l.user_name,
        'Bill type': AUDIT_ENTITY_LABELS[l.entity_type],
        'Bill no': l.entity_number,
        Action: AUDIT_ACTION_LABELS[l.action],
        Summary: l.summary,
      };
      if (!l.changes.length) out.push({ ...base, Field: '', Before: '', After: '' });
      for (const c of l.changes) out.push({ ...base, Field: c.field, Before: formatAuditValue(c.before), After: formatAuditValue(c.after) });
    }
    exportReportToExcel(`Audit_Log_${todayISO()}.xlsx`, 'Audit Log', out);
  };

  const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-[#C88A12]';
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold text-slate-700">
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`mt-1 block ${input}`} />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`mt-1 block ${input}`} />
          </label>
          <label className="text-xs font-semibold text-slate-700">
            User
            <select value={user} onChange={(e) => setUser(e.target.value)} className={`mt-1 block ${input}`}>
              <option value="">All users</option>
              {users.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-700">
            Bill type
            <select value={type} onChange={(e) => setType(e.target.value as '' | AuditEntityType)} className={`mt-1 block ${input}`}>
              <option value="">All bills</option>
              {(Object.keys(AUDIT_ENTITY_LABELS) as AuditEntityType[]).map((t) => (
                <option key={t} value={t}>
                  {AUDIT_ENTITY_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-700">
            Action
            <select value={action} onChange={(e) => setAction(e.target.value as '' | AuditAction)} className={`mt-1 block ${input}`}>
              <option value="">All actions</option>
              {(Object.keys(AUDIT_ACTION_LABELS) as AuditAction[]).map((a) => (
                <option key={a} value={a}>
                  {AUDIT_ACTION_LABELS[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="relative min-w-[200px] flex-1 text-xs font-semibold text-slate-700">
            Bill no / text
            <Search className="pointer-events-none absolute bottom-2.5 left-3 h-4 w-4 text-slate-400" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. SJ-2026-1004" className={`mt-1 block w-full pl-9 ${input}`} />
          </label>
          <button
            type="button"
            onClick={exportExcel}
            disabled={!rows.length}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#C88A12] px-4 py-2 text-sm font-semibold text-white hover:bg-[#AE750B] disabled:opacity-45"
          >
            <Download className="h-4 w-4" /> Export Excel
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <p className="text-sm text-slate-600">
          <strong className="font-mono-num text-slate-900">{rows.length}</strong> entr{rows.length === 1 ? 'y' : 'ies'}. Click an entry to see
          exactly what changed.
        </p>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No history matches these filters. Changes are recorded from now on.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {auditPager.pageItems.map((l) => (
              <AuditEntryRow key={l.id} log={l} showBill />
            ))}
          </ul>
        )}
        <Pagination pager={auditPager} />
      </div>
    </div>
  );
};
