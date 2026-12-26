// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const getMock = vi.hoisted(() => vi.fn());
const fleet = vi.hoisted(() => ({ user: false }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => `t:${key}` }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));
vi.mock('@/lib/auth', () => ({ useIsFleetUser: () => fleet.user }));

import { FINANCE_ALLOWED, FLEET_USER_PERMISSIONS } from '@evtivity/lib/permissions';
import { rolePermissionCeiling } from '@/lib/permission-ceiling';
import { PermissionEditor, type PermissionGroup } from '../PermissionEditor';

const GROUPS: PermissionGroup[] = [
  {
    resource: 'stations',
    kind: 'page',
    labelKey: 'users.permissionGroups.stations',
    permissions: ['stations:search', 'stations:read', 'stations:write'],
  },
  {
    resource: 'settings.payment',
    kind: 'settings',
    labelKey: 'users.permissionGroups.settings.payment',
    permissions: ['settings.payment:read', 'settings.payment:write'],
  },
];

function renderEditor(value: string[], onChange = vi.fn()): ReturnType<typeof vi.fn> {
  getMock.mockResolvedValue(GROUPS);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PermissionEditor value={value} onChange={onChange} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe('PermissionEditor', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
    fleet.user = false;
  });

  it('selects all, reads only or nothing among the presets', () => {
    getMock.mockResolvedValue(GROUPS);
    const onChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PermissionEditor
          value={[]}
          onChange={onChange}
          presets={['stations:write', 'sites:read']}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 't:users.selectAllRights' }));
    expect(onChange).toHaveBeenLastCalledWith(['stations:write', 'sites:read']);
    fireEvent.click(screen.getByRole('button', { name: 't:users.readOnlyRights' }));
    expect(onChange).toHaveBeenLastCalledWith(['stations:read', 'sites:read']);
    fireEvent.click(screen.getByRole('button', { name: 't:users.clearAllRights' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('offers a fleet user the fleet user permissions from the built-in catalog', async () => {
    fleet.user = true;
    renderEditor([]);
    expect(await screen.findByText('t:users.permissionGroups.fleets')).toBeTruthy();
    expect(screen.getByText('t:users.permissionGroups.fleetCards')).toBeTruthy();
    expect(screen.getByText('t:users.permissionGroups.settings.apiKeys')).toBeTruthy();
    expect(screen.queryByText('t:users.permissionGroups.stations')).toBeNull();
    // The catalog route is closed to fleet users: the editor never asks for it.
    expect(getMock).not.toHaveBeenCalled();
  });

  it('translates group labels and the read and write labels', async () => {
    renderEditor([]);
    expect(await screen.findByText('t:users.permissionGroups.stations')).toBeTruthy();
    expect(screen.getByText('t:users.permissionGroups.settings.payment')).toBeTruthy();
    expect(screen.getAllByText('t:users.permissionRead')).toHaveLength(2);
    expect(screen.getAllByText('t:users.permissionWrite')).toHaveLength(2);
  });

  it('puts page groups under Pages and settings groups under Settings by kind', async () => {
    renderEditor([]);
    const pages = (await screen.findByText('t:users.pagePermissions')).parentElement;
    const settings = screen.getByText('t:users.settingsPermissions').parentElement;
    expect(pages?.textContent).toContain('t:users.permissionGroups.stations');
    expect(pages?.textContent).not.toContain('settings.payment');
    expect(settings?.textContent).toContain('t:users.permissionGroups.settings.payment');
    expect(settings?.textContent).not.toContain('permissionGroups.stations');
  });

  it('selects read with write', async () => {
    const onChange = renderEditor([]);
    fireEvent.click(
      await screen.findByLabelText('t:users.permissionWrite', {
        selector: '#perm-stations\\:write',
      }),
    );
    expect(onChange).toHaveBeenCalledWith(['stations:write', 'stations:read']);
  });

  it('offers a fleet user the billing profile write only, without adding a read outside its list', async () => {
    fleet.user = true;
    const onChange = renderEditor([]);
    expect(await screen.findByText('t:users.permissionGroups.fleetBilling')).toBeTruthy();
    expect(document.getElementById('perm-fleetBilling:read')).toBeNull();
    fireEvent.click(
      screen.getByLabelText('t:users.permissionWrite', { selector: '#perm-fleetBilling\\:write' }),
    );
    expect(onChange).toHaveBeenCalledWith(['fleetBilling:write']);
  });

  it('never offers a Finance Manager a permission outside the finance allow-list', async () => {
    const allowed = rolePermissionCeiling({ fleetUser: false, roleName: 'finance_manager' });
    expect(allowed).toEqual(FINANCE_ALLOWED);
    getMock.mockResolvedValue([
      ...GROUPS,
      {
        resource: 'invoices',
        kind: 'page',
        labelKey: 'users.permissionGroups.invoices',
        permissions: ['invoices:read', 'invoices:write'],
      },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <PermissionEditor value={[]} onChange={vi.fn()} allowed={allowed} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('t:users.permissionGroups.invoices')).toBeTruthy();
    // Station search only (D28): the group shows its search permission, no read or write.
    expect(screen.getByText('t:users.permissionGroups.stations')).toBeTruthy();
    expect(document.querySelector('#perm-stations\\:search')).not.toBeNull();
    expect(document.querySelector('#perm-stations\\:read')).toBeNull();
    expect(document.querySelector('#perm-stations\\:write')).toBeNull();
    expect(screen.queryByText('t:users.permissionGroups.settings.payment')).toBeNull();
  });

  it('picks the ceiling of the role: fleet user list, finance allow-list, else none', () => {
    expect(rolePermissionCeiling({ fleetUser: true, roleName: 'fleet_manager' })).toEqual(
      FLEET_USER_PERMISSIONS,
    );
    expect(rolePermissionCeiling({ fleetUser: false, roleName: 'operator' })).toBeUndefined();
    expect(rolePermissionCeiling({ fleetUser: false, roleName: undefined })).toBeUndefined();
  });
});

describe('PermissionEditor search permission (D28)', () => {
  it('stores search on its own and shows it implied, locked, while read is held', async () => {
    const onChange = renderEditor([]);
    const search = await screen.findByLabelText<HTMLInputElement>('t:users.permissionSearch', {
      selector: '#perm-stations\\:search',
    });
    expect(search.checked).toBe(false);
    fireEvent.click(search);
    expect(onChange).toHaveBeenCalledWith(['stations:search']);
    cleanup();
    renderEditor(['stations:read']);
    const implied = await screen.findByLabelText<HTMLInputElement>('t:users.permissionSearch', {
      selector: '#perm-stations\\:search',
    });
    expect(implied.checked).toBe(true);
    expect(implied.disabled).toBe(true);
  });
});
