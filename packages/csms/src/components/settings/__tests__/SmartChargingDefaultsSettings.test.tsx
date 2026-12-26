// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn(), put: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { SmartChargingDefaultsSettings } from '../SmartChargingDefaultsSettings';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

function setup(settings: Record<string, unknown>): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SmartChargingDefaultsSettings settings={settings} />
    </QueryClientProvider>,
  );
}

function toggle(): HTMLElement {
  return screen.getByRole('switch', { name: 'settings.smartChargingDefaults.iso15118' });
}

function power(): HTMLInputElement {
  return screen.getByLabelText('settings.smartChargingDefaults.defaultMaxPower');
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: /common\.save/ }));
}

beforeEach(() => {
  apiMock.put.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ISO 15118 charging profile settings', () => {
  it('shows the stored values, and the defaults while unset', () => {
    setup({ 'smartCharging.iso15118Enabled': false, 'smartCharging.defaultMaxPowerW': 11000 });
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(power().value).toBe('11000');
    cleanup();
    setup({});
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(power().value).toBe('22000');
  });

  it('turns the profiles off after the confirmation and saves both values', async () => {
    setup({ 'smartCharging.iso15118Enabled': true, 'smartCharging.defaultMaxPowerW': 22000 });
    fireEvent.click(toggle());
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.toggleOff.confirm' }));
    fireEvent.change(power(), { target: { value: '7400' } });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/smartCharging.iso15118Enabled', {
        value: false,
      });
    });
    expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/smartCharging.defaultMaxPowerW', {
      value: 7400,
    });
  });

  it('refuses a power that is not a whole number of watts in range', async () => {
    setup({});
    fireEvent.change(power(), { target: { value: '0' } });
    save();
    expect(
      await screen.findByText('settings.smartChargingDefaults.defaultMaxPowerRange'),
    ).toBeTruthy();
    fireEvent.change(power(), { target: { value: '7.5' } });
    save();
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});
