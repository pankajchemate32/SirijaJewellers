import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export const PAGE_SIZES = [25, 50, 100, 200] as const;

export interface Pager<T> {
  page: number;
  pageCount: number;
  size: number;
  total: number;
  pageItems: T[];
  setPage: (page: number) => void;
  setSize: (size: number) => void;
}

/**
 * Shows a long list one page at a time. Goes back to page 1 when the list
 * gets longer or shorter (a filter or search changed) or `resetKey` changes.
 */
export function usePagination<T>(items: T[], initialSize = 25, resetKey?: unknown): Pager<T> {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(initialSize);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / size));

  useEffect(() => {
    setPage(1);
  }, [total, size, resetKey]);

  const current = Math.min(Math.max(1, page), pageCount);
  const pageItems = useMemo(() => items.slice((current - 1) * size, current * size), [items, current, size]);

  return { page: current, pageCount, size, total, pageItems, setPage, setSize };
}

/** "Showing 26–50 of 340", rows per page, and Previous / Next. Hidden for short lists. */
export function Pagination<T>({ pager, className = '' }: { pager: Pager<T>; className?: string }) {
  const { page, pageCount, size, total, setPage, setSize } = pager;
  if (total <= PAGE_SIZES[0]) return null;
  const from = (page - 1) * size + 1;
  const to = Math.min(total, page * size);
  const btn =
    'inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div className={`no-print flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-slate-600 ${className}`}>
      <span>
        Showing <strong className="font-mono-num text-slate-900">{from}–{to}</strong> of{' '}
        <strong className="font-mono-num text-slate-900">{total}</strong>
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5">
          <span>Rows per page</span>
          <select
            value={size}
            onChange={(e) => setSize(Number(e.target.value))}
            className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-[#C88A12]"
          >
            {PAGE_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className={btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>
          <ChevronLeft className="h-3.5 w-3.5" /> Previous
        </button>
        <span className="font-mono-num">
          Page {page} of {pageCount}
        </span>
        <button type="button" className={btn} disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
          Next <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
