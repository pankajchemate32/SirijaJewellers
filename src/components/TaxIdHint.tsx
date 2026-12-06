import React from 'react';
import { TaxIdInfo } from '../utils/format';

/** Small tag under the "GSTIN / PAN" field: which one was typed, or what is wrong with it. */
export const TaxIdHint: React.FC<{ info: TaxIdInfo }> = ({ info }) => {
  if (info.error) {
    return <p className="mt-1 text-xs text-rose-600">{info.error}</p>;
  }
  if (info.kind === 'GSTIN') {
    return (
      <p className="mt-1 text-xs font-medium text-emerald-700">
        GSTIN ✓ <span className="font-normal text-slate-500">· PAN {info.pan}</span>
      </p>
    );
  }
  if (info.kind === 'PAN') {
    return <p className="mt-1 text-xs font-medium text-emerald-700">PAN ✓</p>;
  }
  return null;
};
