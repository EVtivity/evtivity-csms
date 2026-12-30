// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({ permissions: new Set<string>() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (permission: string) => h.permissions.has(permission),
}));
vi.mock('@/lib/api', () => ({
  api: {
    get: (url: string) =>
      Promise.resolve(
        url.includes('matching-stations')
          ? { data: [], total: 0 }
          : { id: 'fwc_1', name: 'Fall rollout', status: 'draft' },
      ),
  },
}));
vi.mock('@/components/firmware-campaign/DetailsTab', () => ({
  FirmwareCampaignDetailsTab: () => <div data-testid="details" />,
}));
vi.mock('@/components/firmware-campaign/CampaignsTab', () => ({
  FirmwareCampaignsTab: () => null,
}));
vi.mock('@/components/firmware-campaign/MatchingStationsTab', () => ({
  FirmwareCampaignMatchingStationsTab: () => null,
}));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: () => <div data-testid="entity-history" />,
}));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
vi.mock('@/components/copyable-id', () => ({ CopyableId: () => null }));
vi.mock('@/components/back-button', () => ({ BackButton: () => null }));

import { FirmwareCampaignDetail } from '../FirmwareCampaignDetail';

// jsdom has no ResizeObserver; the Tabs list observes its width for scroll buttons.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

function renderAt(path: string): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/firmware-campaigns/:id" element={<FirmwareCampaignDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('FirmwareCampaignDetail', () => {
  it('offers History only with audit:read', async () => {
    h.permissions = new Set(['audit:read']);
    renderAt('/firmware-campaigns/fwc_1?tab=audit-history');
    expect(await screen.findByRole('tab', { name: 'audit.history' })).toBeTruthy();
    expect(screen.getByTestId('entity-history')).toBeTruthy();
    cleanup();

    h.permissions = new Set(['settings.firmware:read']);
    renderAt('/firmware-campaigns/fwc_1?tab=audit-history');
    expect(await screen.findByRole('tab', { name: 'common.details' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'audit.history' })).toBeNull();
    expect(screen.queryByTestId('entity-history')).toBeNull();
  });
});
