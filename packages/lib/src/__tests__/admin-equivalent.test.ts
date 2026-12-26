// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  ADMIN_EQUIVALENT_PERMISSIONS,
  createUserNeedsProof,
  isAdminEquivalent,
  updateUserNeedsProof,
} from '../admin-equivalent.js';
import { permissionCatalog } from '../permissions.js';

describe('isAdminEquivalent', () => {
  it('holds for every catalog permission', () => {
    expect(isAdminEquivalent(permissionCatalog.all())).toBe(true);
  });

  it.each(ADMIN_EQUIVALENT_PERMISSIONS)('holds for %s alone', (permission) => {
    expect(isAdminEquivalent([permission])).toBe(true);
  });

  it('does not hold for a set without them', () => {
    expect(isAdminEquivalent(['stations:read', 'payments:write', 'users:read'])).toBe(false);
    expect(isAdminEquivalent([])).toBe(false);
  });

  it('names only catalog permissions', () => {
    for (const permission of ADMIN_EQUIVALENT_PERMISSIONS) {
      expect(permissionCatalog.isKnown(permission)).toBe(true);
    }
  });
});

describe('proof of the account for user changes', () => {
  const plain = ['stations:read'];
  it('is needed to create an admin-equivalent user and a Finance Manager', () => {
    expect(createUserNeedsProof({ roleName: 'viewer', permissions: plain })).toBe(false);
    expect(createUserNeedsProof({ roleName: 'viewer', permissions: ['users:write'] })).toBe(true);
    expect(createUserNeedsProof({ roleName: 'finance_manager', permissions: plain })).toBe(true);
  });

  const edit = {
    held: plain,
    roleName: 'viewer',
    newRole: null,
    accountChanged: false,
    ssoLinkGranted: false,
  };
  it.each([
    ['a changed name', {}, false],
    ['the email address of a viewer', { accountChanged: true }, false],
    ['the email address of an admin', { accountChanged: true, held: ['users:write'] }, true],
    [
      'the email address of a Finance Manager',
      { accountChanged: true, roleName: 'finance_manager' },
      true,
    ],
    ['the single sign-on link', { ssoLinkGranted: true }, true],
    [
      'a role that grants nothing new',
      { newRole: { name: 'operator', defaults: ['stations:read'] } },
      false,
    ],
    [
      'a role that grants a permission',
      { newRole: { name: 'operator', defaults: ['stations:write'] } },
      true,
    ],
    [
      'a promotion to Finance Manager without a new permission',
      { newRole: { name: 'finance_manager', defaults: ['stations:read'] } },
      true,
    ],
    [
      'the same Finance Manager role sent again',
      { roleName: 'finance_manager', newRole: { name: 'finance_manager', defaults: [] } },
      false,
    ],
  ])('%s', (_name, change, needed) => {
    expect(updateUserNeedsProof({ ...edit, ...change })).toBe(needed);
  });
});
