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

import { IntegrationsSettings } from '../IntegrationsSettings';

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

function ttlInput(): HTMLInputElement {
  return screen.getByLabelText('settings.ocppOfflineCommandTtl');
}

// The OCPP CSMS settings Save is the last Save of the tab, after the data plan card.
function clickOcppDefaultsSave(): void {
  const saves = screen.getAllByRole('button', { name: /common\.save/ });
  const last = saves[saves.length - 1];
  if (last == null) throw new Error('no Save button');
  fireEvent.click(last);
}

beforeEach(() => {
  apiMock.get.mockResolvedValue({});
  apiMock.put.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Integrations > OCPP Defaults: offline command expiry', () => {
  it('shows the stored hours, and 24 while unset', () => {
    setup('ocppDefaults', { 'ocpp.offlineCommandTtlHours': 48 });
    expect(ttlInput().value).toBe('48');
    cleanup();
    setup('ocppDefaults', {});
    expect(ttlInput().value).toBe('24');
  });

  it('saves the hours with the other OCPP defaults', async () => {
    setup('ocppDefaults', { 'ocpp.offlineCommandTtlHours': 24 });
    fireEvent.change(ttlInput(), { target: { value: '72' } });
    clickOcppDefaultsSave();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/ocpp.offlineCommandTtlHours', {
        value: 72,
      });
    });
  });

  it('saves only the settings the server reads', async () => {
    setup('ocppDefaults', { 'ocpp.connectionTimeout': 120, 'ocpp.resetRetries': 3 });
    fireEvent.change(ttlInput(), { target: { value: '72' } });
    clickOcppDefaultsSave();
    await waitFor(() => {
      expect(apiMock.put.mock.calls.map(([url]) => url as string)).toEqual([
        '/v1/settings/ocpp.offlineCommandTtlHours',
      ]);
    });
  });

  it('refuses hours outside 1 to 8760 and sends nothing', async () => {
    setup('ocppDefaults', {});
    fireEvent.change(ttlInput(), { target: { value: '8761' } });
    clickOcppDefaultsSave();
    expect(await screen.findByText('validation.wholeNumberRange')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('opens the Driver Sign-Up and Messages tabs with their new cards', () => {
    setup('portalRegistration', {});
    expect(screen.getByText('settings.portalRegistration.title')).toBeTruthy();
    cleanup();
    setup('messages', {});
    expect(screen.getByText('settings.maintenanceMessage.title')).toBeTruthy();
  });
});
