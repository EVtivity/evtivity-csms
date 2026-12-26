// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));
vi.mock('@/components/SessionCharts', () => ({ SessionCharts: () => null }));

import i18n from '@/i18n';
import { ApiError } from '@/lib/api';
import { ToastProvider } from '@/components/ui/toast';
import { GuestSession } from '../GuestSession';

const TOKEN = 'a'.repeat(20);
const base = {
  status: 'charging',
  stationOcppId: 'CS-1',
  evseId: 1,
  currency: 'USD',
  energyDeliveredWh: '170',
  currentCostCents: 45,
  finalCostCents: null,
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  endedAt: null,
  stationOnline: true,
  receiptEmail: 'w***@gmial.com',
  payment: { heldCents: 5000, chargedCents: null, state: 'held', currency: 'USD' },
};
let status: () => Promise<unknown>;

function renderPage(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[`/guest-session/${TOKEN}`]}>
          <Routes>
            <Route path="/guest-session/:sessionToken" element={<GuestSession />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  getMock.mockImplementation((path: string) =>
    path.includes('/status/') ? status() : Promise.resolve({ data: [] }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the guest session page', () => {
  it('keeps the values and Stop when the connection is lost', async () => {
    status = () => Promise.resolve(base);
    renderPage();
    expect(await screen.findByTestId('guest-cost')).toHaveProperty('textContent', '$0.45');
    status = () => Promise.reject(new TypeError('Failed to fetch'));
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(await screen.findByTestId('guest-connection-lost')).toBeTruthy();
    expect(screen.getByTestId('guest-cost').textContent).toBe('$0.45');
    expect(screen.getByRole('button', { name: 'Stop Charging' })).toBeTruthy();
  });

  it('asks for the cable with the time left, and names the hold', async () => {
    status = () =>
      Promise.resolve({
        ...base,
        status: 'payment_authorized',
        startExpiresAt: new Date(Date.now() + 125_500).toISOString(),
      });
    renderPage();
    const card = await screen.findByTestId('guest-plug-in');
    expect(card.textContent).toMatch(/Plug the cable into your car now\.Time left: 2:0\d/);
    expect(screen.getByTestId('guest-payment').textContent).toContain('$50.00 is held');
  });

  it('asks on after the end until the payment is final, then says what was charged', async () => {
    const ended = { ...base, status: 'completed', finalCostCents: 45, endReason: 'fault' };
    status = () => Promise.resolve({ ...ended, payment: { ...base.payment, state: 'settling' } });
    renderPage();
    expect((await screen.findByTestId('guest-end-reason')).textContent).toContain('fault');
    status = () =>
      Promise.resolve({
        ...ended,
        payment: { ...base.payment, state: 'charged', chargedCents: 45 },
      });
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(screen.getByTestId('guest-payment').textContent).toBe(
      '$50.00 was held, $0.45 charged, the rest is released.',
    );
  });

  it('says that an unknown session does not exist', async () => {
    status = () => Promise.reject(new ApiError(404, { code: 'SESSION_NOT_FOUND' }));
    renderPage();
    expect(await screen.findByText(/This session does not exist/)).toBeTruthy();
    expect(screen.queryByText('Retry')).toBeNull();
  });

  it('corrects a mistyped email address, with a hint for a known domain', async () => {
    localStorage.setItem('evtivity.guestStart:CS-1:1', 'b'.repeat(64));
    status = () => Promise.resolve(base);
    postMock.mockResolvedValue({ receiptEmail: 'w***@gmail.com' });
    renderPage();
    fireEvent.click(await screen.findByText('Correct the email address'));
    fireEvent.change(screen.getByLabelText(/Email/), { target: { value: 'walt@gmial.com' } });
    fireEvent.click(screen.getByTestId('email-suggestion'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(postMock).toHaveBeenCalledWith(`/v1/portal/guest/receipt-email/${TOKEN}`, {
      startKey: 'b'.repeat(64),
      email: 'walt@gmail.com',
    });
  });

  it('offers the correction only on the device that started the session', async () => {
    // Whoever opens the emailed link has no start key.
    status = () => Promise.resolve(base);
    renderPage();
    expect((await screen.findByTestId('guest-receipt-email')).textContent).toContain(
      'w***@gmial.com',
    );
    expect(screen.queryByText('Correct the email address')).toBeNull();
  });

  it('says why a paid start ended at the bank, and names no hold at a free charger', async () => {
    status = () =>
      Promise.resolve({
        ...base,
        status: 'failed',
        endReason: 'payment_refused',
        payment: { ...base.payment, state: 'never_held', chargedCents: 0 },
      });
    renderPage();
    expect((await screen.findByTestId('guest-end-reason')).textContent).toContain(
      'Your bank refused the payment',
    );
    expect(screen.getByTestId('guest-payment').textContent).toBe(
      'This attempt took no money from your credit card.',
    );
    cleanup();
    status = () =>
      Promise.resolve({
        ...base,
        status: 'payment_authorized',
        payment: null,
        startExpiresAt: new Date(Date.now() + 125_500).toISOString(),
      });
    renderPage();
    expect((await screen.findByTestId('guest-plug-in')).textContent).toMatch(
      /After that the start ends\.$/,
    );
    expect(screen.queryByTestId('guest-payment')).toBeNull();
  });
});
