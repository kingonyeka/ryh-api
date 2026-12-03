import { ALL_PERMISSIONS, expandPermissions, isPermission, PERMISSIONS } from './permissions';

describe('permissions', () => {
  it('names every permission as resource:action', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(permission).toMatch(/^[a-z_]+:[a-z_]+$/);
      expect(PERMISSIONS[permission].label.length).toBeGreaterThan(0);
    }
  });

  it('expands the wildcard to every permission', () => {
    expect(expandPermissions(['*'])).toEqual(ALL_PERMISSIONS);
  });

  it('drops unknown permissions, duplicates, and sorts', () => {
    expect(expandPermissions(['staff:read', 'nope:nope', 'members:read', 'staff:read'])).toEqual([
      'members:read',
      'staff:read',
    ]);
    expect(isPermission('orders:refund')).toBe(true);
    expect(isPermission('orders:steal')).toBe(false);
  });
});
