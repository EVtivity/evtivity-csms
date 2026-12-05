// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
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

vi.mock('@/lib/guest-start', () => ({
  guestStartExtras: vi.fn((_s: string, _e: string, language: string) =>
    Promise.resolve({ language }),
  ),
}));

vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));

vi.mock('@/lib/charger-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/charger-utils')>()),
  checkGuestConnectorStatus: vi.fn(() => Promise.resolve({ connectorStatus: 'occupied' })),
}));

import { GuestCheckout } from '../GuestCheckout';

type Owed = { key: string; versionId: string; versionNumber: number; requirement: string }[];

const LEGAL_URL = '/v1/portal/legal/current?lang=en';

const DOCUMENTS = [
  { key: 'terms_of_service', name: 'Terms of Service', system: true },
  { key: 'charging_rules', name: 'Charging Rules', system: false },
  { key: 'privacy_policy', name: 'Privacy Policy', system: true },
].map((d) => ({ ...d, requirement: 'accept', current: null }));

const OWED: Owed = [
  { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
  { key: 'privacy_policy', versionId: 'ldv_p1', versionNumber: 1, requirement: 'acknowledge' },
];

/** Two system documents and an operator-added one, in the operator's order. */
const OWED_THREE: Owed = [
  { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
  { key: 'charging_rules', versionId: 'ldv_r1', versionNumber: 1, requirement: 'accept' },
  { key: 'privacy_policy', versionId: 'ldv_p1', versionNumber: 1, requirement: 'accept' },
];

let owedNow: Owed = OWED;

function answer(url: string): Promise<unknown> {
  if (url === LEGAL_URL) return Promise.resolve({ documents: DOCUMENTS, owed: owedNow });
  return Promise.resolve({ paymentEnabled: false, isFree: true, isSimulator: false });
}

function renderCheckout(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/charge/CS-1/1/checkout']}>
        <Routes>
          <Route path="/charge/:stationId/:evseId/checkout" element={<GuestCheckout />} />
          <Route path="/guest-session/:token" element={<p>guest session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  owedNow = OWED;
  getMock.mockReset();
  postMock.mockReset();
});

describe('GuestCheckout legal checkbox (OD-3)', () => {
  it('shows one unchecked checkbox with the documents to accept and to read linked apart', async () => {
    getMock.mockImplementation(answer);
    renderCheckout();
    const box = await screen.findByLabelText<HTMLInputElement>('legal.guestConsentBoth');
    expect(box.checked).toBe(false);
    expect(getMock).toHaveBeenCalledWith(LEGAL_URL);
    const toAccept = screen.getByTestId('guest-legal-to-accept');
    const toRead = screen.getByTestId('guest-legal-to-read');
    expect(
      within(toAccept).getByRole('link', { name: 'Terms of Service' }).getAttribute('href'),
    ).toBe('/terms-of-service');
    expect(within(toRead).getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe(
      '/privacy-policy',
    );
  });

  it('links every owed document in the API order, an operator-added one under /legal', async () => {
    owedNow = OWED_THREE;
    getMock.mockImplementation(answer);
    postMock.mockResolvedValue({ sessionToken: 'tok_guest_1' });
    renderCheckout();
    fireEvent.click(await screen.findByLabelText('legal.guestConsentAccept'));
    const links = within(screen.getByTestId('guest-legal-consent')).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Terms of Service', '/terms-of-service'],
      ['Charging Rules', '/legal/charging_rules'],
      ['Privacy Policy', '/privacy-policy'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'charger.startCharging' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/portal/guest/start/CS-1/1', {
        language: 'en',
        legalAcceptances: [
          { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
          { documentKey: 'charging_rules', versionId: 'ldv_r1' },
          { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
        ],
      });
    });
  });

  it('refuses to start without the checkbox and sends the owed versions with it', async () => {
    getMock.mockImplementation(answer);
    postMock.mockResolvedValue({ sessionToken: 'tok_guest_1' });
    renderCheckout();
    const start = await screen.findByRole('button', { name: 'charger.startCharging' });
    fireEvent.click(start);
    expect(await screen.findByText('legal.guestConsentRequired')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('legal.guestConsentBoth'));
    fireEvent.click(start);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/portal/guest/start/CS-1/1', {
        language: 'en',
        legalAcceptances: [
          { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
          { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
        ],
      });
    });
    expect(await screen.findByText('guest session page')).toBeTruthy();
  });

  it('keeps the checkout closed when the documents cannot be read', async () => {
    getMock.mockImplementation((url: string) =>
      url === LEGAL_URL ? Promise.reject(new Error('down')) : answer(url),
    );
    renderCheckout();
    expect(await screen.findByText('errors.LEGAL_ACCEPTANCE_UNAVAILABLE')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'charger.startCharging' })).toBeNull();
  });
});
