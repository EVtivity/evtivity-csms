// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('@/lib/api', () => ({
  api: { get: getMock },
  ApiError: class ApiError extends Error {},
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

import { Activity } from '../Activity';

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

function session(id: string): Record<string, unknown> {
  return {
    id,
    status: 'completed',
    siteName: `Site ${id}`,
    stationName: null,
    siteCity: null,
    energyDeliveredWh: 1000,
    finalCostCents: 100,
    taxCents: 0,
    currency: 'EUR',
    startedAt: '2026-10-01T10:00:00Z',
    endedAt: '2026-10-01T11:00:00Z',
  };
}

function mockApi(total: number): void {
  getMock.mockImplementation((path: string) =>
    Promise.resolve(
      path.startsWith('/v1/portal/sessions?')
        ? { data: [session(path.includes('page=2') ? 'b' : 'a')], total }
        : path.startsWith('/v1/portal/sessions/monthly-summary')
          ? {
              totalCostCents: 0,
              totalEnergyWh: 0,
              sessionCount: 0,
              currency: 'EUR',
              totalCo2AvoidedKg: 0,
            }
          : { efficiencyMiPerKwh: 3.5 },
    ),
  );
}

function renderPage(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Activity />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function listCalls(): string[] {
  return getMock.mock.calls
    .map(([path]) => String(path))
    .filter((path) => path.startsWith('/v1/portal/sessions?'));
}

describe('Activity', () => {
  it('pages the session list by page number from 1, never by offset', async () => {
    mockApi(0);
    renderPage();
    await waitFor(() => {
      expect(listCalls().length).toBeGreaterThan(0);
    });
    expect(listCalls()[0]).toMatch(/[?&]page=1(&|$)/);
    expect(listCalls()[0]).not.toContain('offset=');
    // One page: no page controls.
    expect(screen.queryByText('common.next')).toBeNull();
  });

  it('shows one page at a time with Prev and Next', async () => {
    mockApi(15);
    renderPage();
    expect(await screen.findByText('Site a')).toBeTruthy();
    expect(screen.getByText('common.pageOf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(await screen.findByText('Site b')).toBeTruthy();
    expect(screen.queryByText('Site a')).toBeNull();
    expect(listCalls().some((path) => /[?&]page=2(&|$)/.test(path))).toBe(true);
  });

  it('switches the metric with the shared option switch', async () => {
    mockApi(0);
    renderPage();
    screen.getByRole('radiogroup', { name: 'activity.metricLabel' });
    const cost = screen.getByRole('radio', { name: 'activity.cost' });
    expect(cost.getAttribute('aria-checked')).toBe('true');
    expect(await screen.findByText('common.inclTax')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'activity.energy' }));
    expect(
      screen.getByRole('radio', { name: 'activity.energy' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.queryByText('common.inclTax')).toBeNull();
  });

  it.each([
    [{ status: 'partially_refunded', refundedCents: 300 }, 'activity.refunded'],
    [{ status: 'failed', refundedCents: 0 }, 'activity.paymentFailed'],
    [{ status: 'captured', refundedCents: 0 }, null],
    [null, null],
  ])('says what became of the payment %j', async (payment, note) => {
    mockApi(1);
    const answer = getMock.getMockImplementation() as (path: string) => Promise<unknown>;
    getMock.mockImplementation((path: string) =>
      path.startsWith('/v1/portal/sessions?')
        ? Promise.resolve({ data: [{ ...session('a'), payment }], total: 1 })
        : answer(path),
    );
    renderPage();
    await screen.findByText('Site a');
    const shown = ['activity.refunded', 'activity.paymentFailed'].filter(
      (key) => screen.queryByText(key) != null,
    );
    expect(shown).toEqual(note != null ? [note] : []);
  });

  const showSession = async (over: Record<string, unknown>): Promise<string> => {
    mockApi(1);
    const answer = getMock.getMockImplementation() as (path: string) => Promise<unknown>;
    getMock.mockImplementation((path: string) =>
      path.startsWith('/v1/portal/sessions?')
        ? Promise.resolve({ data: [{ ...session('a'), ...over }], total: 1 })
        : answer(path),
    );
    renderPage();
    return (await screen.findByText('Site a')).closest('a')?.textContent ?? '';
  };

  it.each([
    [{ pausedBy: null }, 'sessionDetail.charging'],
    [{ pausedBy: 'charger' }, 'status.suspended_evse'],
    [{ pausedBy: 'vehicle' }, 'sessionDetail.idle'],
  ])('shows the cost and the state of a running session: %j', async (over, state) => {
    const row = await showSession({
      ...over,
      status: 'active',
      endedAt: null,
      finalCostCents: null,
      currentCostCents: 321,
    });
    expect(row).toContain('3.21');
    expect(row).toContain(state);
  });

  it.each([
    ['fleet', 'fleetBilling.sessionLine'],
    ['member', 'fleetBilling.memberSessionLine'],
  ])('names the fleet a session is billed to (%s)', async (invoicedTo, line) => {
    const accountBilling = { state: 'unbilled', fleetName: 'Acme', invoicedTo };
    expect(await showSession({ accountBilling })).toContain(line);
  });

  it('names no fleet while fleets are off', async () => {
    const accountBilling = { state: 'unbilled', fleetName: null };
    expect(await showSession({ accountBilling })).not.toContain('fleetBilling');
  });
});

describe('the month Activity opens with', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('is the month in the zone of the driver, not of the browser', async () => {
    // Still December 31 in New York, the zone of the driver, and January 1 in Berlin.
    vi.stubEnv('TZ', 'Europe/Berlin');
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T02:00:00Z') });
    expect(new Date().getFullYear()).toBe(2027);
    mockApi(1);
    renderPage();
    await waitFor(() => {
      expect(listCalls()[0]).toContain('month=2026-12');
    });
    fireEvent.click(screen.getByRole('button', { name: 'activity.nextMonth' }));
    expect(listCalls().some((path) => path.includes('month=2027'))).toBe(false);
  });
});
