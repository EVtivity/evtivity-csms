// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/GoogleMapPicker', () => ({ GoogleMapPicker: () => null }));
const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { IntegrationsSettings } from '../IntegrationsSettings';

let pncData: Record<string, unknown> = {};

function setup(sub: string, settings: Record<string, unknown>): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[`/settings?sub=${sub}`]}>
      <QueryClientProvider client={client}>
        <IntegrationsSettings settings={settings} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  pncData = {};
  apiMock.get.mockImplementation((url: string) =>
    Promise.resolve(url === '/v1/pnc/settings' ? pncData : {}),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('switches that save at once', () => {
  it.each([
    ['reservation', 'reservation.enabled', 'settings.reservationEnabled'],
    ['support', 'support.enabled', 'settings.supportEnabled'],
    ['guest', 'guest.enabled', 'settings.guestChargingEnabled'],
    ['roaming', 'roaming.enabled', 'settings.roamingEnabled'],
    ['fleet', 'fleet.enabled', 'settings.fleetEnabled'],
  ])('%s goes back and says why when the save fails', async (sub, key, name) => {
    let refuse: (err: Error) => void = () => undefined;
    apiMock.put.mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    setup(sub, { [key]: false });
    const toggle = await screen.findByRole('switch', { name });
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    });
    expect(apiMock.put).toHaveBeenCalledWith(`/v1/settings/${key}`, { value: true });
    refuse(new ApiError(403, { error: 'Not allowed' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({ title: 'Not allowed', variant: 'destructive' });
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });
});

describe('Split Billing', () => {
  it('shows the reason of a failed save on the page', async () => {
    apiMock.put.mockRejectedValue(new ApiError(403, { error: 'Not allowed' }));
    setup('pricing', { 'pricing.splitBillingEnabled': true });
    fireEvent.click(await screen.findByRole('button', { name: /save/i }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not allowed');
    expect(toastMock).not.toHaveBeenCalled();
  });
});

describe('Plug & Charge connection test', () => {
  beforeEach(() => {
    pncData = { 'pnc.enabled': true, 'pnc.provider': 'hubject' };
  });

  it('says why it failed', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(400, { error: 'Hubject needs a base URL', code: 'PNC_PROVIDER_INCOMPLETE' }),
    );
    setup('pnc', {});
    fireEvent.click(await screen.findByRole('button', { name: 'settings.pncTestConnection' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Hubject needs a base URL');
  });

  it('waits until the typed provider is saved', async () => {
    setup('pnc', {});
    const test = await screen.findByRole('button', { name: 'settings.pncTestConnection' });
    expect((test as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('settings.pncTestSaveFirst')).toBeNull();
    fireEvent.change(screen.getByLabelText('settings.pncProvider'), {
      target: { value: 'local' },
    });
    expect((test as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('settings.pncTestSaveFirst')).toBeTruthy();
  });
});
