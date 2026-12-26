// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, permissions } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  permissions: new Set<string>(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) => permissions.has(permission),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { EnergyAssetForm } from '../EnergyAssetForm';
import type { EnergyAssetItem } from '../load-management-types';

const SOLAR: EnergyAssetItem = {
  id: 'ena_solar',
  siteId: 'site1',
  type: 'solar',
  name: 'Carport Solar',
  capacityKwh: null,
  peakKwp: 120,
  inverterKw: 100,
  maxDischargeKw: null,
  maxChargeKw: null,
  phases: 3,
  connectionTransformerId: null,
  connectionPanelId: null,
  gridCharging: 'never',
  reservePercent: 10,
  telemetry: 'none',
  readingTtlSeconds: 60,
  reading: null,
  supply: { state: 'none', counted: false, creditKw: 0, loadKw: 0 },
} as unknown as EnergyAssetItem;

const LOT = {
  siteType: 'parking_lot',
  spotsPerRow: 6,
  rows: 3,
  facingDeg: 0,
  transformers: [],
  energyAssets: [{ id: 'ena_solar', row: 0 }],
};

function mockSite(
  layoutSettings: Record<string, unknown>,
  layoutDesignType: string | null = null,
): void {
  apiMock.get.mockImplementation((url: string) => {
    if (url === '/v1/sites/site1') {
      return Promise.resolve({
        siteType: layoutSettings['siteType'],
        layoutDesignType,
        layoutSettings,
        powerEquipment: {
          transformers: [],
          energyAssets: [
            {
              id: 'ena_solar',
              type: 'solar',
              name: 'Carport Solar',
              capacityKwh: null,
              peakKwp: 120,
            },
          ],
        },
      });
    }
    if (url === '/v1/sites/site1/layout') return Promise.resolve([]);
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

function renderForm(asset: EnergyAssetItem | undefined = SOLAR): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <EnergyAssetForm
        siteId="site1"
        asset={asset}
        transformers={[]}
        panels={[]}
        simulatedAllowed={false}
        open
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

function rowSelect(): HTMLSelectElement | null {
  return document.getElementById('asset-solar-row') as HTMLSelectElement | null;
}

// The asset form is shown only to viewers who may save it.
beforeEach(() => {
  permissions.add('loadManagement:write');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  permissions.clear();
});

describe('EnergyAssetForm solar carport row (owner decision 2026-11-04)', () => {
  it('stores a new row with the asset, in one request', async () => {
    mockSite(LOT);
    apiMock.patch.mockResolvedValue({});
    renderForm();
    await waitFor(() => {
      expect(rowSelect()?.value).toBe('0');
    });
    expect(rowSelect()?.options).toHaveLength(3);
    fireEvent.change(rowSelect() as HTMLSelectElement, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    expect(apiMock.patch).toHaveBeenCalledWith(
      '/v1/sites/site1/energy-assets/ena_solar',
      expect.objectContaining({ carportRow: 2 }),
    );
  });

  it('sends no row when it stays the same', async () => {
    mockSite(LOT);
    apiMock.patch.mockResolvedValue({});
    renderForm();
    await waitFor(() => {
      expect(rowSelect()?.value).toBe('0');
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    expect(apiMock.patch.mock.calls[0]?.[1]).not.toHaveProperty('carportRow');
  });

  it('offers no row on another site type, or once the site has a saved layout', async () => {
    mockSite({ ...LOT, siteType: 'custom' });
    renderForm();
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/sites/site1/layout');
    });
    expect(rowSelect()).toBeNull();
    cleanup();

    mockSite(LOT, 'parking_lot');
    renderForm();
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/sites/site1/layout');
    });
    expect(rowSelect()).toBeNull();
  });
});
