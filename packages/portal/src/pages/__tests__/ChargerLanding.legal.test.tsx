// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The free guest start on the charger page answers the owed legal documents
// with the same one checkbox as the guest checkout.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, post: postMock } };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: unknown) => unknown) =>
    selector({ isAuthenticated: false, driver: null }),
}));
vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));
vi.mock('@/hooks/use-station-events', () => ({ useStationEvents: () => undefined }));
vi.mock('@/hooks/use-price-display', () => ({ usePriceDisplay: () => null }));
vi.mock('@/lib/guest-start', () => ({
  guestStartExtras: vi.fn(() => Promise.resolve({ language: 'en' })),
}));
vi.mock('@/lib/charger-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/charger-utils')>()),
  checkGuestConnectorStatus: vi.fn(() => Promise.resolve({ connectorStatus: 'occupied' })),
}));

import { ApiError } from '@/lib/api';
import { ChargerLanding } from '../ChargerLanding';

type Owed = { key: string; versionId: string; versionNumber: number; requirement: string }[];

const OWED: Owed = [
  { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
  { key: 'privacy_policy', versionId: 'ldv_p1', versionNumber: 1, requirement: 'acknowledge' },
];

const LEGAL_URL = '/v1/portal/legal/current?lang=en';

const DOCUMENTS = [
  { key: 'terms_of_service', name: 'Terms of Service', system: true },
  { key: 'charging_rules', name: 'Charging Rules', system: false },
  { key: 'privacy_policy', name: 'Privacy Policy', system: true },
].map((d) => ({ ...d, requirement: 'accept', current: null }));

const EVSE_PAGE = {
  stationId: 'CS-1',
  siteId: 'sit_1',
  model: null,
  isOnline: true,
  isSimulator: false,
  siteName: 'Parkhaus',
  siteAddress: 'Main Street 1',
  siteCity: null,
  siteState: null,
  maintenance: null,
  stationUnavailable: false,
  evse: {
    evseId: 1,
    connectors: [
      {
        connectorId: 1,
        connectorType: 'Type2',
        maxPowerKw: 11,
        maxCurrentAmps: 16,
        status: 'available',
      },
    ],
    reservationExpiresAt: null,
  },
  unit: null,
};

function mockGets(owed: () => Owed): void {
  getMock.mockImplementation((url: string) => {
    if (url === LEGAL_URL) return Promise.resolve({ documents: DOCUMENTS, owed: owed() });
    if (url.includes('/guest/charger-config/')) {
      return Promise.resolve({ isFree: true, paymentEnabled: false, isSimulator: false });
    }
    return Promise.resolve(EVSE_PAGE);
  });
}

function renderPage(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/charge/CS-1/1']}>
        <Routes>
          <Route path="/charge/:stationId/:evseId" element={<ChargerLanding />} />
          <Route path="/guest-session/:token" element={<p>guest session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  localStorage.clear();
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
});

describe('free guest start legal consent', () => {
  it('requires the box and sends the owed versions with the free start', async () => {
    mockGets(() => OWED);
    postMock.mockResolvedValue({ sessionToken: 'gst_1' });
    renderPage();
    const box = await screen.findByLabelText<HTMLInputElement>('legal.guestConsentBoth');
    expect(box.checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'charger.startCharging' }));
    expect(await screen.findByText('legal.guestConsentRequired')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();

    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'charger.startCharging' }));
    expect(await screen.findByText('guest session page')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith(
      '/v1/portal/guest/start/CS-1/1',
      expect.objectContaining({
        legalAcceptances: [
          { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
          { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
        ],
      }),
    );
  });

  it('starts without the box when nothing is owed', async () => {
    mockGets(() => []);
    postMock.mockResolvedValue({ sessionToken: 'gst_1' });
    renderPage();
    const start = await screen.findByRole('button', { name: 'charger.startCharging' });
    await waitFor(() => {
      expect((start as HTMLButtonElement).disabled).toBe(false);
    });
    expect(screen.queryByTestId('guest-legal-consent')).toBeNull();
    fireEvent.click(start);
    expect(await screen.findByText('guest session page')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith(
      '/v1/portal/guest/start/CS-1/1',
      expect.objectContaining({ legalAcceptances: [] }),
    );
  });

  it('loads a version published meanwhile unchecked after the refusal (LA-L4)', async () => {
    let owed = OWED;
    mockGets(() => owed);
    postMock.mockImplementation(() => {
      owed = [
        { key: 'terms_of_service', versionId: 'ldv_t2', versionNumber: 2, requirement: 'accept' },
        OWED[1] as Owed[number],
      ];
      return Promise.reject(
        new ApiError(400, { error: 'owed', code: 'LEGAL_ACCEPTANCE_REQUIRED' }),
      );
    });
    renderPage();
    fireEvent.click(await screen.findByLabelText('legal.guestConsentBoth'));
    fireEvent.click(screen.getByRole('button', { name: 'charger.startCharging' }));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('legal.guestConsentBoth').checked).toBe(false);
    });
    expect(getMock.mock.calls.filter(([u]) => u === LEGAL_URL)).toHaveLength(2);
  });

  it('sends an operator-added document with the free start, in the API order', async () => {
    mockGets(() => [
      { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
      { key: 'charging_rules', versionId: 'ldv_r1', versionNumber: 1, requirement: 'accept' },
      { key: 'privacy_policy', versionId: 'ldv_p1', versionNumber: 1, requirement: 'accept' },
    ]);
    postMock.mockResolvedValue({ sessionToken: 'gst_1' });
    renderPage();
    fireEvent.click(await screen.findByLabelText('legal.guestConsentAccept'));
    expect(screen.getByRole('link', { name: 'Charging Rules' }).getAttribute('href')).toBe(
      '/legal/charging_rules',
    );
    fireEvent.click(screen.getByRole('button', { name: 'charger.startCharging' }));
    expect(await screen.findByText('guest session page')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith(
      '/v1/portal/guest/start/CS-1/1',
      expect.objectContaining({
        legalAcceptances: [
          { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
          { documentKey: 'charging_rules', versionId: 'ldv_r1' },
          { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
        ],
      }),
    );
  });
});
