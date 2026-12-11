/**
 * Roles and permissions (spec Section 4). The server checks these on every
 * request; the UI uses the same table only to hide buttons.
 */
export const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'orders.view', //            Orders dekhna
  'orders.approve', //         QR order approve/reject
  'orders.kitchen_status', //  Order status badalna (Preparing/Ready)
  'orders.serve', //           Served mark karna
  'orders.cancel', //          Order/item cancel (cashier only before preparing, with reason)
  'orders.cancel_any', //      Cancel after preparing (manager/owner)
  'orders.create', //          Manual order (bina QR)
  'discount.give', //          Discount dena (with limits)
  'discount.unlimited', //     Discount above limits
  'bill.manage', //            Bill print aur payment
  'sessions.close', //         Table free karna
  'tables.view', //            Table map
  'tables.transfer', //        Table transfer/merge
  'tables.manage', //          Tables CRUD + QR cards
  'menu.edit', //              Menu aur prices badalna
  'items.availability', //     Item out-of-stock karna
  'calls.handle', //           Call alerts dekhna / done karna
  'devices.block', //          Customer device block karna
  'reports.view', //           Reports
  'reports.all_days', //       Reports for any date range (cashier: only today)
  'staff.manage', //           Staff users
  'settings.manage', //        Settings
  'backup.manage', //          Backup/restore, license
  'system.info', //            System info (IP, devices)
  'audit.view', //             Audit log: kis ne kya cancel/discount/delete kiya
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: readonly Role[] = ROLES;
const WAITER_PLUS: readonly Role[] = ['owner', 'manager', 'cashier', 'waiter'];
const CASHIER_PLUS: readonly Role[] = ['owner', 'manager', 'cashier'];
const MANAGER_PLUS: readonly Role[] = ['owner', 'manager'];
const OWNER: readonly Role[] = ['owner'];

export const PERMISSION_MATRIX: Record<Permission, readonly Role[]> = {
  'orders.view': ALL,
  'orders.approve': WAITER_PLUS,
  'orders.kitchen_status': ['owner', 'manager', 'kitchen'],
  'orders.serve': WAITER_PLUS,
  'orders.cancel': CASHIER_PLUS,
  'orders.cancel_any': MANAGER_PLUS,
  'orders.create': WAITER_PLUS,
  'discount.give': CASHIER_PLUS,
  'discount.unlimited': OWNER,
  'bill.manage': CASHIER_PLUS,
  'sessions.close': CASHIER_PLUS,
  'tables.view': ALL,
  'tables.transfer': WAITER_PLUS,
  'tables.manage': MANAGER_PLUS,
  'menu.edit': MANAGER_PLUS,
  'items.availability': ['owner', 'manager', 'cashier', 'kitchen'],
  'calls.handle': WAITER_PLUS,
  'devices.block': WAITER_PLUS,
  'reports.view': CASHIER_PLUS,
  'reports.all_days': MANAGER_PLUS,
  'staff.manage': OWNER,
  'settings.manage': OWNER,
  'backup.manage': OWNER,
  'system.info': OWNER,
  'audit.view': MANAGER_PLUS,
};

export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return PERMISSION_MATRIX[permission].includes(role);
}

export function permissionsOf(role: Role): Permission[] {
  return PERMISSIONS.filter((p) => PERMISSION_MATRIX[p].includes(role));
}

/** Default screen for a role after PIN login. */
export function homeRouteOf(role: Role): string {
  switch (role) {
    case 'kitchen':
      return '/kitchen';
    case 'waiter':
      return '/waiter';
    case 'cashier':
      return '/cashier';
    default:
      return '/admin';
  }
}
