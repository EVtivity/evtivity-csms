// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => `t:${key}` }),
}));
vi.mock('@/components/site-multi-picker', () => ({
  SiteMultiPicker: () => <div data-testid="site-picker" />,
}));
vi.mock('@/components/fleet-combobox', () => ({ FleetCombobox: () => null }));

import { UserAccessField, accessKindForRole, offeredRoles } from '../UserAccessField';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>([]);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

const ROLES = [
  { id: 'rol_000000000002', name: 'operator' },
  { id: 'rol_000000000004', name: 'fleet_manager' },
  { id: 'rol_000000000005', name: 'finance_manager' },
];

function renderField(roleName: string, kind: 'all' | 'sites'): void {
  render(
    <UserAccessField
      idPrefix="test"
      kind={kind}
      onKindChange={vi.fn()}
      siteIds={[]}
      onSiteIdsChange={vi.fn()}
      fleetIds={[]}
      onFleetIdsChange={vi.fn()}
      canGrantAllSites
      roleName={roleName}
    />,
  );
}

describe('UserAccessField and the Finance Manager role (D6)', () => {
  afterEach(() => {
    cleanup();
  });

  it('gives the Finance Manager role All Sites, whatever the access before', () => {
    expect(accessKindForRole('finance_manager', 'sites')).toBe('all');
    expect(accessKindForRole('finance_manager', 'fleets')).toBe('all');
    expect(accessKindForRole('operator', 'sites')).toBe('sites');
  });

  it('forces All Sites, offers no site list and says why', () => {
    renderField('finance_manager', 'all');
    const select = screen.getByRole('combobox');
    expect((select as HTMLSelectElement).disabled).toBe(true);
    expect(select.querySelector('option[value="sites"]')).toBeNull();
    expect(screen.queryByTestId('site-picker')).toBeNull();
    expect(screen.getByText(/t:users.access.financeManagerAllSitesOnly/)).toBeTruthy();
  });

  it('keeps the site list for other roles', () => {
    renderField('operator', 'sites');
    expect(screen.getByTestId('site-picker')).toBeTruthy();
  });

  it('offers the Finance Manager role only to an actor with access to every site', () => {
    const names = (list: { name: string }[]): string[] => list.map((r) => r.name);
    expect(names(offeredRoles(ROLES, true))).toContain('finance_manager');
    expect(names(offeredRoles(ROLES, false, undefined, false))).toEqual(['operator']);
    // A user who holds the role keeps it on the list.
    expect(names(offeredRoles(ROLES, false, 'rol_000000000005', false))).toEqual([
      'operator',
      'finance_manager',
    ]);
  });
});
