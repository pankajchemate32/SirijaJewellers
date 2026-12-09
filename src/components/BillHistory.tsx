import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, History } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { AUDIT_ACTION_LABELS, formatAuditValue } from '../lib/audit';
import { AuditChange, AuditEntityType, AuditLog } from '../types/database';
import { formatDateTimeDisplay } from '../utils/format';

/** Field-level before/after table of one history entry. */
export const AuditChangesTable: React.FC<{ changes: AuditChange[] }> = ({ changes }) =>
  changes.length === 0 ? null : (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-slate-500">
            <th className="py-1.5 pr-3 font-semibold">What</th>
            <th className="py-1.5 pr-3 font-semibold">Before</th>
            <th className="py-1.5 font-semibold">After</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {changes.map((c, i) => (
            <tr key={i} className="align-top">
              <td className="py-1.5 pr-3 font-medium text-slate-800">{c.field}</td>
              <td className="py-1.5 pr-3 text-rose-700">{formatAuditValue(c.before)}</td>
              <td className="py-1.5 text-emerald-700">{formatAuditValue(c.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

export const AuditEntryRow: React.FC<{ log: AuditLog; showBill?: boolean }> = ({ log, showBill }) => {
  const [open, setOpen] = useState(false);
  const hasDetails = log.changes.length > 0;
  return (
    <li className="py-2.5">
      <button
        type="button"
        onClick={() => hasDetails && setOpen((o) => !o)}
        className={`flex w-full items-start gap-2 text-left ${hasDetails ? 'cursor-pointer' : 'cursor-default'}`}
      >
        {hasDetails ? (
          open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <span className="flex-1 text-sm">
          <span className="font-semibold text-slate-900">{AUDIT_ACTION_LABELS[log.action]}</span>
          {showBill && <span className="ml-1.5 font-mono-num text-slate-700">{log.entity_number}</span>}
          <span className="text-slate-600"> · {log.summary}</span>
          <span className="block text-xs text-slate-500">
            {formatDateTimeDisplay(log.created_at)} · {log.user_name || 'Unknown user'}
          </span>
        </span>
      </button>
      {open && (
        <div className="ml-6 mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <AuditChangesTable changes={log.changes} />
        </div>
      )}
    </li>
  );
};

/** Admin: who created / changed this bill, when, and what changed. */
export const BillHistory: React.FC<{ entityType: AuditEntityType; entityId: string }> = ({ entityType, entityId }) => {
  const { db } = useStore();
  const logs = useMemo(
    () =>
      db.audit_logs
        .filter((l) => l.entity_type === entityType && l.entity_id === entityId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [db.audit_logs, entityType, entityId]
  );
  return (
    <section className="no-print rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <History className="h-4 w-4 text-slate-500" /> History
      </h3>
      {logs.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">No changes recorded for this bill yet (bills made before the history log started have none).</p>
      ) : (
        <ul className="mt-1 divide-y divide-slate-100">
          {logs.map((l) => (
            <AuditEntryRow key={l.id} log={l} />
          ))}
        </ul>
      )}
    </section>
  );
};
