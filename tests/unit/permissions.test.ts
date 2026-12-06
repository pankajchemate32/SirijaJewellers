import { describe, expect, it } from 'vitest';
import { allowedSections, can, canOpen, canReadTable, homeSection, normalizeRole } from '../../src/lib/permissions';

describe('roles', () => {
  it('Admin can do everything', () => {
    expect(allowedSections('admin')).toEqual(expect.arrayContaining(['settings', 'sales', 'purchases', 'urd', 'masters', 'reports']));
    expect(can('admin', 'settings.edit')).toBe(true);
  });

  it('Manager can do everything except change application settings', () => {
    // Manager opens Settings only for users and metal rates; shop settings stay Admin-only.
    expect(can('manager', 'users.manage')).toBe(true);
    expect(can('manager', 'users.manageAdmins')).toBe(false);
    expect(can('manager', 'data.replace')).toBe(false);
    expect(can('manager', 'settings.edit')).toBe(false);
    for (const s of ['dashboard', 'sales', 'urd', 'purchases', 'inventory', 'customers', 'suppliers', 'masters', 'reports'] as const) {
      expect(canOpen('manager', s), s).toBe(true);
    }
  });

  it('Purchase: purchase bills, suppliers and inventory only', () => {
    expect(allowedSections('purchase').sort()).toEqual(['inventory', 'purchases', 'suppliers']);
    expect(can('purchase', 'sale.create')).toBe(false);
    expect(canReadTable('purchase', 'customers')).toBe(false);
    expect(homeSection('purchase')).toBe('purchases');
  });

  it('Sales: sales bills, URD bills and customers only', () => {
    expect(allowedSections('sales').sort()).toEqual(['customers', 'sales', 'urd']);
    expect(can('sales', 'purchase.create')).toBe(false);
    expect(can('sales', 'urd.cancel')).toBe(false);
    expect(canReadTable('sales', 'suppliers')).toBe(false);
  });

  it('old roles map to new ones', () => {
    expect(normalizeRole('owner')).toBe('admin');
    expect(normalizeRole('staff')).toBe('sales');
  });
});
