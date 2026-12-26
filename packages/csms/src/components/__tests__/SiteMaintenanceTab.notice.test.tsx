// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { get: getMock, post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError };
});

vi.mock('@/lib/auth', () => ({ useAuth: () => null, useHasPermission: () => true }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { SiteMaintenanceTab } from '../SiteMaintenanceTab';

const ACTIVE_WINDOW = {
  id: 'mnt_1',
  status: 'active',
  type: 'scheduled',
  startAt: '2026-11-11T10:00:00.000Z',
  plannedStartAt: '2026-11-11T10:00:00.000Z',
  plannedEndAt: '2026-12-12T10:00:00.000Z',
  affectedStationIds: ['sta_1'],
  activeSessionPolicy: 'ignore',
  customMessage: null,
  reason: 'Cable replacement',
  reservationsCancelledCount: 0,
  sessionsStoppedCount: 0,
  rollout: { offline: { accepted: 1, total: 1 }, reasserted: null, restored: null },
};

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe('SiteMaintenanceTab active window notice', () => {
  it('shows the active window as the shared warning Alert with its title and actions', async () => {
    getMock.mockImplementation((url: string) => {
      if (url.endsWith('/maintenance/status')) {
        return Promise.resolve({ current: ACTIVE_WINDOW, upcoming: [] });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    const title = await screen.findByText('maintenance.activeNow');
    const alert = title.closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.className).toContain('text-warning-text');
    expect(alert?.className).toContain('bg-warning/10');
    expect(title.tagName).toBe('H5');
    expect(alert?.textContent).toContain('Cable replacement');
    expect(alert?.textContent).toContain('common.edit');
    expect(alert?.textContent).toContain('maintenance.endNow');
  });
});

describe('SiteMaintenanceTab impact of a new window', () => {
  const STATION = {
    id: 'sta_1',
    stationId: 'CS-1',
    isOnline: true,
    hasActiveSession: true,
    upcomingReservationCount: 0,
  };
  async function openCreate(upcomingReservationCount: number): Promise<void> {
    getMock.mockImplementation((url: string) => {
      if (url.includes('/station-preview')) {
        return Promise.resolve([{ ...STATION, upcomingReservationCount }]);
      }
      if (url.endsWith('/maintenance/status')) {
        return Promise.resolve({ current: null, upcoming: [] });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    await screen.findByText('CS-1');
  }

  it('says that the sessions keep running, and stops them only with that choice', async () => {
    await openCreate(2);
    const impact = await screen.findByTestId('maintenance-impact-preview');
    expect(impact.textContent).toContain('maintenance.impactSessionsRun');
    expect(impact.textContent).toContain('maintenance.impactReservations');
    fireEvent.change(screen.getByLabelText('maintenance.sessionPolicy'), {
      target: { value: 'stop_graceful' },
    });
    expect(impact.textContent).toContain('maintenance.impactSessionsStop');
    expect(impact.textContent).not.toContain('maintenance.impactSessionsRun');
  });

  it('warns of nothing when the sessions keep running and no reservation is cancelled', async () => {
    await openCreate(0);
    expect(screen.queryByTestId('maintenance-impact-preview')).toBeNull();
  });
});

describe('SiteMaintenanceTab with an empty date', () => {
  const clear = (label: string): void => {
    const date = screen.getByLabelText<HTMLInputElement>(label, { selector: 'input' });
    fireEvent.change(date, { target: { value: '' } });
    fireEvent.blur(date);
  };

  function renderTab(current: unknown): void {
    getMock.mockImplementation((url: string) => {
      if (url.endsWith('/maintenance/status')) return Promise.resolve({ current, upcoming: [] });
      if (url.includes('/station-preview')) return Promise.resolve([]);
      return Promise.resolve({ data: [], total: 0 });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  }

  it('keeps the edit form of a window whose end is cleared', async () => {
    renderTab(ACTIVE_WINDOW);
    fireEvent.click(await screen.findByRole('button', { name: /common\.edit/ }));
    clear('maintenance.endsAtLabel');
    expect(screen.getByText('maintenance.editingActive')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /common\.save/ }).disabled).toBe(
      true,
    );
  });

  it('keeps the form of a new window whose end is cleared', async () => {
    renderTab(null);
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    clear('maintenance.end');
    expect(screen.getByLabelText('maintenance.sessionPolicy')).toBeTruthy();
  });
});
