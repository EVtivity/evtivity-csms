// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { putMock } = vi.hoisted(() => ({ putMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: () => Promise.resolve(undefined), put: putMock },
  ApiError: class extends Error {},
}));

// The viewer holds settings.system:write at every site.
const access = vi.hoisted(() => ({ allSites: true }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => access.allSites,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { WebPaymentSettings } from '../WebPaymentSettings';

function renderSettings(settings: Record<string, unknown> | undefined, readOnly = false): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <WebPaymentSettings settings={settings} readOnly={readOnly} />
    </QueryClientProvider>,
  );
}

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WebPaymentSettings', () => {
  it('shows a missing hold switch as off and the other defaults: 180 s, 60 s, 8, station default', () => {
    renderSettings(undefined);
    expect(field('settings.webPayments.holdEnabled').checked).toBe(false);
    expect(field('settings.webPayments.holdSeconds').value).toBe('180');
    expect(field('settings.webPayments.validity').value).toBe('60');
    expect(field('settings.webPayments.length').value).toBe('8');
    expect(field('settings.webPayments.quality').value).toBe('');
  });

  it('saves only the changed settings', async () => {
    putMock.mockResolvedValue({});
    renderSettings({ 'webPayments.holdEvse.enabled': false, 'webPayments.holdEvse.seconds': 180 });
    fireEvent.click(field('settings.webPayments.holdEnabled'));
    fireEvent.change(field('settings.webPayments.holdSeconds'), { target: { value: '120' } });
    fireEvent.change(field('settings.webPayments.quality'), { target: { value: 'Quartile' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(3);
    });
    expect(putMock).toHaveBeenCalledWith('/v1/settings/webPayments.holdEvse.enabled', {
      value: true,
    });
    expect(putMock).toHaveBeenCalledWith('/v1/settings/webPayments.holdEvse.seconds', {
      value: 120,
    });
    expect(putMock).toHaveBeenCalledWith('/v1/settings/webPayments.qr.codeQuality', {
      value: 'Quartile',
    });
    expect(await screen.findByText('settings.webPayments.saved')).toBeTruthy();
  });

  it.each([
    ['settings.webPayments.holdSeconds', '29', 'settings.webPayments.holdSecondsInvalid'],
    ['settings.webPayments.holdSeconds', '301', 'settings.webPayments.holdSecondsInvalid'],
    ['settings.webPayments.validity', '5', 'settings.webPayments.validityInvalid'],
    ['settings.webPayments.length', '33', 'settings.webPayments.lengthInvalid'],
  ])('refuses %s = %s and saves nothing', (label, value, message) => {
    renderSettings(undefined);
    fireEvent.change(field(label), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(screen.getByText(message)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('shows the settings read-only without the right to change them', () => {
    renderSettings({ 'webPayments.holdEvse.enabled': true }, true);
    expect(field('settings.webPayments.holdEnabled').checked).toBe(true);
    expect(field('settings.webPayments.holdEnabled').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
    expect(screen.getByText('settings.systemSettingsReadOnly')).toBeTruthy();
    cleanup();
    access.allSites = false;
    renderSettings({}, true);
    expect(screen.getByText('settings.companyWideSettingsReadOnly')).toBeTruthy();
    access.allSites = true;
  });
});
