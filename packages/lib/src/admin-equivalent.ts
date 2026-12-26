// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { permissionCatalog } from './permissions.js';
import { requiresAllSites } from './user-access-scope.js';

/**
 * Permissions that reach every other one: managing users and their
 * permissions, sign-in security, API keys, system settings and payment
 * settings.
 */
export const ADMIN_EQUIVALENT_PERMISSIONS: readonly string[] = [
  'users:write',
  'settings.security:write',
  'settings.apiKeys:write',
  'settings.system:write',
  'settings.payment:write',
];

/**
 * Whether a permission set is admin-equivalent: it holds
 * every catalog permission, or any permission that reaches the others. Creating
 * such a user, changing its email or granting such a set takes a fresh proof
 * from a session.
 */
export function isAdminEquivalent(permissions: readonly string[]): boolean {
  const held = new Set(permissions);
  if (ADMIN_EQUIVALENT_PERMISSIONS.some((p) => held.has(p))) return true;
  const all = permissionCatalog.all();
  return all.length > 0 && all.every((p) => held.has(p));
}

/**
 * Whether creating a user takes a fresh proof of the signed-in account: an
 * admin-equivalent user, or one whose role reaches every site (a Finance
 * Manager holds lasting access to money). The API checks it and the Create
 * User page asks for the proof by the same rule.
 */
export function createUserNeedsProof(user: {
  roleName: string;
  permissions: readonly string[];
}): boolean {
  return isAdminEquivalent(user.permissions) || requiresAllSites(user.roleName);
}

/** The stored user, and the changes an edit makes to it. */
export interface UserEdit {
  /** The permissions the user holds. */
  held: readonly string[];
  /** Its role before the edit; '' when it is not known. */
  roleName: string;
  /** The new role and its default permissions, null while the role stays. */
  newRole: { name: string; defaults: readonly string[] } | null;
  /** The email address or phone moves, or the account is reactivated. */
  accountChanged: boolean;
  /** The user may now link a single sign-on account. */
  ssoLinkGranted: boolean;
}

/**
 * Whether editing a user takes a fresh proof of the signed-in account: a new
 * role that grants a permission the user lacks or reaches every site, the
 * single sign-on link, and moving the email address or phone, or reactivating
 * the account, of a user that is privileged before or after the edit.
 */
export function updateUserNeedsProof(edit: UserEdit): boolean {
  if (edit.ssoLinkGranted) return true;
  const { newRole } = edit;
  if (newRole != null) {
    if (newRole.defaults.some((p) => !edit.held.includes(p))) return true;
    if (requiresAllSites(newRole.name) && newRole.name !== edit.roleName) return true;
  }
  return (
    edit.accountChanged &&
    (isAdminEquivalent(edit.held) ||
      isAdminEquivalent(newRole?.defaults ?? edit.held) ||
      requiresAllSites(edit.roleName) ||
      requiresAllSites(newRole?.name ?? ''))
  );
}
