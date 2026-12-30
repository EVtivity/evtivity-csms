// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import en from '@/i18n/locales/en.json';

const { postMock, toastMock, permissions } = vi.hoisted(() => ({
  postMock: vi.fn(),
  toastMock: vi.fn(),
  permissions: new Set(['sessions:write']),
}));

const texts = en.sessions.checkBilling as Record<string, string>;
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, values: Record<string, string> = {}) =>
      (texts[key.replace('sessions.checkBilling.', '')] ?? key).replace(
        /\{\{(\w+)\}\}/g,
        (_match, name: string) => values[name] ?? '',
      ),
  }),
}));
vi.mock('@/navigation/route-access', () => ({ useCanOpenPath: () => () => true }));
vi.mock('@/lib/api', () => ({ api: { post: postMock } }));
vi.mock('@/lib/error-message', () => ({ getErrorMessage: () => 'reason' }));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (state: { permissions: string[] }) => unknown) =>
    select({ permissions: [...permissions] }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import {
  SessionCheckBillingCard,
  type ImplausibleSession,
} from '../session/SessionCheckBillingCard';

function renderCard(overrides: Partial<ImplausibleSession>): void {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <SessionCheckBillingCard
          timezone="UTC"
          session={{
            id: 'ses_1',
            stationId: 'sta_1',
            startedAt: '2026-12-23T10:00:00Z',
            endedAt: '2026-12-23T11:00:00Z',
            energyDeliveredWh: 11_000,
            implausible: 'energy',
            implausibleDetails: { readingWh: 5_016_000 },
            implausibleCheckedAt: null,
            ...overrides,
          }}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  permissions.add('sessions:write');
});

describe('SessionCheckBillingCard', () => {
  it('shows nothing for an ordinary session', () => {
    renderCard({ implausible: null });
    expect(screen.queryByTestId('session-check-billing')).toBeNull();
  });

  it('links to the power setting of the connector', () => {
    renderCard({ implausible: 'rating', implausibleDetails: { deliveredKw: 3.5, ratedKw: 0.1 } });
    expect(screen.getByRole('link').getAttribute('href')).toBe('/stations/sta_1?tab=connectors');
  });

  it('says what the station reported and what was billed', () => {
    renderCard({});
    expect(screen.getByTestId('session-check-billing').textContent).toContain(
      'a meter reading of 5,016.00 kWh that does not fit the session. That reading was not used, and 11.00 kWh were billed.',
    );
  });

  it('says it for a wrong time beside a wrong reading', () => {
    renderCard({
      implausible: 'both',
      implausibleDetails: { stationAt: '2020-01-01T00:00:00Z' },
    });
    const text = screen.getByTestId('session-check-billing').textContent;
    expect(text).toContain('more energy than the connector can deliver. 11.00 kWh were billed.');
    expect(text).toMatch(/reported the time .*2020.* which cannot be right/);
  });

  it('says that the readings of the end could not be processed', () => {
    renderCard({ implausibleDetails: { endReadingsFailed: true } });
    expect(screen.getByTestId('session-check-billing').textContent).toContain(
      'sent with the end could not be processed. 11.00 kWh were billed.',
    );
  });

  it('says that the start arrived long after its time', () => {
    renderCard({
      implausible: 'time',
      implausibleDetails: { startArrivedAt: '2026-12-23T10:50:00Z' },
    });
    const text = screen.getByTestId('session-check-billing').textContent;
    expect(text).toMatch(/reported the start at .*10:00.* received it only at .*10:50/);
    expect(text).not.toContain('which cannot be right');
  });

  it('says that energy was billed although the times of the station are too short', () => {
    renderCard({ implausibleDetails: { clockTooShort: true } });
    expect(screen.getByTestId('session-check-billing').textContent).toMatch(
      /At one point .* in the time the station reported until then\. .* so 11\.00 kWh were billed/,
    );
  });

  it('asks for the plug type and power when they are not known', () => {
    renderCard({ implausibleDetails: { plugUnknown: true } });
    expect(screen.getByTestId('session-check-billing').textContent).toMatch(
      /At one point .* more than a usual fast charger .* 11\.00 kWh were billed\. .* enter both/,
    );
  });

  it('says what the meter counted from the start to the end', () => {
    renderCard({ implausibleDetails: { stopEnergyWh: 9000 } });
    expect(screen.getByTestId('session-check-billing').textContent).toContain(
      'counted 9.00 kWh from the start to the end, but its readings between add up to 11.00 kWh',
    );
  });

  it('names the setting to check for a session above the rated power', () => {
    renderCard({
      implausible: 'rating',
      implausibleDetails: { deliveredKw: 22, ratedKw: 7 },
    });
    expect(screen.getByTestId('session-check-billing').textContent).toContain(
      'This connector delivered 22.0 kW. Its maximum power is set to 7.0 kW.',
    );
  });

  it('marks the session as checked', async () => {
    postMock.mockResolvedValue({});
    renderCard({});
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Checked' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/sessions/ses_1/check-billing', {});
    });
  });

  it('offers no button without sessions:write or once checked, and then says when', () => {
    permissions.clear();
    renderCard({});
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    permissions.add('sessions:write');
    renderCard({ implausibleCheckedAt: '2026-12-24T08:00:00Z' });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('session-check-billing').textContent).toContain(
      'Marked as checked on',
    );
  });
});
