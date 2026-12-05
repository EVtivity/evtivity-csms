// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'number' in opts ? `${key}:${String(opts['number'])}` : key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

const { api } = vi.hoisted(() => ({ api: { get: vi.fn() } }));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@/lib/timezone', () => ({ formatDateTime: (value: string) => value }));

import { DriverLegalTab, type DriverLegalAcceptances } from '../DriverLegalTab';

const DATA: DriverLegalAcceptances = {
  documents: [
    {
      key: 'terms_of_service',
      names: { en: 'Terms of Service', de: 'Nutzungsbedingungen' },
      requirement: 'accept',
      currentVersion: { id: 'ldv_t3', number: 3, publishedAt: '2026-12-05T00:00:00.000Z' },
      accepted: { versionNumber: 2, kind: 'accepted', acceptedAt: '2026-12-01T00:00:00.000Z' },
      owed: true,
    },
    {
      key: 'privacy_policy',
      names: { en: 'Privacy Policy' },
      requirement: 'acknowledge',
      currentVersion: { id: 'ldv_p1', number: 1, publishedAt: '2026-12-01T00:00:00.000Z' },
      accepted: { versionNumber: 1, kind: 'acknowledged', acceptedAt: '2026-12-01T00:00:00.000Z' },
      owed: false,
    },
  ],
  history: [
    {
      id: 2,
      documentKey: 'privacy_policy',
      documentNames: { en: 'Privacy Policy' },
      documentArchived: false,
      versionId: 'ldv_p1',
      versionNumber: 1,
      kind: 'acknowledged',
      channel: 'registration',
      ipAddress: '203.0.113.7',
      userAgent: 'Mozilla/5.0',
      acceptedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
};

function renderTab(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DriverLegalTab driverId="drv_1" timezone="UTC" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  api.get.mockReset();
});

describe('DriverLegalTab', () => {
  it("shows each document's status and the driver's answers", async () => {
    api.get.mockResolvedValue(DATA);
    renderTab();
    const terms = await screen.findByTestId('driver-legal-terms_of_service');
    expect(within(terms).getByText('drivers.legal.owed')).toBeTruthy();
    expect(within(terms).getByText('drivers.legal.answer.accepted:2')).toBeTruthy();
    const privacy = screen.getByTestId('driver-legal-privacy_policy');
    expect(within(privacy).getByText('drivers.legal.upToDate')).toBeTruthy();
    expect(screen.getByText('203.0.113.7')).toBeTruthy();
    expect(screen.getByText('drivers.legal.channels.registration')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/v1/drivers/drv_1/legal-acceptances');
  });

  it('names each document in the UI language and marks answers to archived documents', async () => {
    api.get.mockResolvedValue({
      ...DATA,
      history: [
        ...DATA.history,
        {
          id: 3,
          documentKey: 'house-rules',
          documentNames: { en: 'House Rules' },
          documentArchived: true,
          versionId: 'ldv_h1',
          versionNumber: 1,
          kind: 'acknowledged',
          channel: 'portal',
          ipAddress: null,
          userAgent: null,
          acceptedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
    });
    renderTab();
    const terms = await screen.findByTestId('driver-legal-terms_of_service');
    expect(within(terms).getByText('Terms of Service')).toBeTruthy();
    const archived = screen.getByTestId('driver-legal-history-3');
    expect(archived.textContent).toContain('House Rules');
    expect(within(archived).getByText('drivers.legal.archived')).toBeTruthy();
    const active = screen.getByTestId('driver-legal-history-2');
    expect(within(active).queryByText('drivers.legal.archived')).toBeNull();
  });

  it('says when the driver never answered', async () => {
    api.get.mockResolvedValue({ ...DATA, history: [] });
    renderTab();
    expect(await screen.findByText('drivers.legal.noHistory')).toBeTruthy();
  });
});
