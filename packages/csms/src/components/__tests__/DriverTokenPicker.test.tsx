// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn() } }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
const { permissions } = vi.hoisted(() => ({
  permissions: new Set<string>(['drivers:read', 'tokens:read']),
}));
vi.mock('@/lib/auth', () => ({ useHasPermission: (perm: string) => permissions.has(perm) }));
vi.mock('@/components/driver-combobox', () => ({
  DriverCombobox: ({
    id,
    value,
    onSelect,
  }: {
    id: string;
    value: { id: string; name: string } | null;
    onSelect: (d: { id: string; name: string } | null) => void;
  }) => (
    <button
      type="button"
      id={id}
      onClick={() => {
        onSelect({ id: 'drv_other', name: 'Other Driver' });
      }}
    >
      {value?.name ?? 'pick'}
    </button>
  ),
}));

import { DriverTokenPicker, tokenUsable } from '../DriverTokenPicker';

const card = (idToken: string, over: Record<string, unknown> = {}) => ({
  id: `dtk_${idToken}`,
  idToken,
  tokenType: 'ISO14443',
  isActive: true,
  revokedAt: null,
  expiresAt: null,
  ...over,
});

function renderPicker(onPick = vi.fn(), simulatorDriverFirst = true) {
  apiMock.get.mockImplementation((url: string) => {
    if (url.startsWith('/v1/drivers?simulatorOnly=true')) {
      return Promise.resolve({
        data: [{ id: 'drv_sim', firstName: 'Simulator', lastName: 'Test Driver' }],
      });
    }
    if (url === '/v1/drivers/drv_sim/tokens') {
      return Promise.resolve([card('SIMTEST-0001'), card('SIMTEST-0002', { isActive: false })]);
    }
    if (url === '/v1/drivers/drv_other/tokens') return Promise.resolve([card('OTHER-1')]);
    return Promise.resolve([]);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DriverTokenPicker simulatorDriverFirst={simulatorDriverFirst} onPick={onPick} />
    </QueryClientProvider>,
  );
  return onPick;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('tokenUsable', () => {
  it('takes an active card that is not revoked or expired', () => {
    expect(tokenUsable(card('A'))).toBe(true);
    expect(tokenUsable(card('A', { isActive: false }))).toBe(false);
    expect(tokenUsable(card('A', { revokedAt: '2026-01-01T00:00:00Z' }))).toBe(false);
    expect(tokenUsable(card('A', { expiresAt: '2020-01-01T00:00:00Z' }))).toBe(false);
  });
});

describe('DriverTokenPicker', () => {
  it('is hidden without drivers:read', () => {
    permissions.delete('drivers:read');
    renderPicker();
    expect(screen.queryByRole('button', { name: 'simulate.pickDriverCard' })).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalled();
    permissions.add('drivers:read');
  });

  it('is hidden without tokens:read: the cards come from a token route', () => {
    permissions.delete('tokens:read');
    renderPicker();
    expect(screen.queryByRole('button', { name: 'simulate.pickDriverCard' })).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalled();
    permissions.add('tokens:read');
  });

  it('opens on the simulator test driver and fills the field with a picked card', async () => {
    const onPick = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'simulate.pickDriverCard' }));
    expect(await screen.findByText('Simulator Test Driver')).toBeTruthy();
    const usable = await screen.findByRole('button', { name: /SIMTEST-0001/ });
    const inactive = screen.getByRole('button', { name: /SIMTEST-0002/ });
    expect(inactive.hasAttribute('disabled')).toBe(true);
    fireEvent.click(usable);
    expect(onPick).toHaveBeenCalledWith('SIMTEST-0001', 'ISO14443');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('picks no driver first at a real station (the Start Session command)', () => {
    renderPicker(vi.fn(), false);
    fireEvent.click(screen.getByRole('button', { name: 'simulate.pickDriverCard' }));
    expect(screen.queryByTestId('simulate-driver-cards')).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalledWith(expect.stringContaining('simulatorOnly=true'));
  });

  it('scrolls the card list inside the dialog and keeps the driver search in view', async () => {
    renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'simulate.pickDriverCard' }));
    await screen.findByRole('button', { name: /SIMTEST-0001/ });
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-h-[90dvh]');
    const cards = screen.getByTestId('simulate-driver-cards');
    expect(cards.hasAttribute('data-dialog-body')).toBe(true);
    expect(cards.className).toContain('overflow-y-auto');
    expect(cards.contains(screen.getByLabelText('simulate.driver'))).toBe(false);
  });

  it("lists another driver's cards once picked", async () => {
    const onPick = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'simulate.pickDriverCard' }));
    fireEvent.click(await screen.findByText('Simulator Test Driver'));
    fireEvent.click(await screen.findByRole('button', { name: /OTHER-1/ }));
    expect(onPick).toHaveBeenCalledWith('OTHER-1', 'ISO14443');
  });
});
