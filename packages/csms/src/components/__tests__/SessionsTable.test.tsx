// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import {
  ALL_SESSIONS_SORT_KEYS,
  FLEET_SESSION_SORT_KEYS,
  SESSION_SORT_KEYS,
  SESSIONS_COLUMNS,
  SessionsTable,
  type Session,
} from '@/components/SessionsTable';
import { useAuth } from '@/lib/auth';
import { buildDefaultVisibility } from '@/lib/column-visibility';

const SESSION: Session = {
  id: 'ses_abc123',
  stationId: 'sta_1',
  stationName: 'CP-001',
  siteName: 'Depot',
  driverId: null,
  driverName: null,
  transactionId: 'tx-1',
  status: 'completed',
  startedAt: '2026-11-01T10:00:00.000Z',
  endedAt: '2026-11-01T11:00:00.000Z',
  idleStartedAt: null,
  energyDeliveredWh: 1000,
  currentCostCents: null,
  finalCostCents: 500,
  currency: 'USD',
  freeVend: false,
  co2AvoidedKg: null,
};

afterEach(() => {
  cleanup();
});

describe('SessionsTable', () => {
  it('lists the session ID first, always visible on desktop and phones', () => {
    const first = SESSIONS_COLUMNS[0];
    expect(first?.key).toBe('sessionId');
    expect(first?.label).toBe('sessions.sessionId');
    expect(first?.alwaysVisible).toBe(true);
    expect(buildDefaultVisibility(SESSIONS_COLUMNS, false)['sessionId']).toBe(true);
    expect(buildDefaultVisibility(SESSIONS_COLUMNS, true)['sessionId']).toBe(true);
  });

  it('sorts by the session ID in every session list', () => {
    expect(SESSION_SORT_KEYS).toContain('sessionId');
    expect(ALL_SESSIONS_SORT_KEYS).toContain('sessionId');
    expect(FLEET_SESSION_SORT_KEYS).toContain('sessionId');
  });

  it('shows the session ID in the first cell as the row identifier', () => {
    useAuth.setState({ permissions: ['sessions:read'], hasAllSiteAccess: true });
    render(
      <MemoryRouter>
        <SessionsTable
          sessions={[SESSION]}
          page={1}
          totalPages={1}
          onPageChange={() => undefined}
          timezone="UTC"
          visibility={buildDefaultVisibility(SESSIONS_COLUMNS, true)}
        />
      </MemoryRouter>,
    );
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers[0]?.startsWith('sessions.sessionId')).toBe(true);
    const row = screen.getByTestId('session-row-ses_abc123');
    const firstCell = within(row).getAllByRole('cell')[0];
    expect(firstCell?.textContent).toBe('ses_abc123');
    expect(firstCell?.className).toContain('text-link');
    expect(firstCell?.className).not.toContain('font-mono');
  });

  it('shows Manual Billing only while the session waits for it, not once it is invoiced', () => {
    const table = (manualBilling: boolean): React.JSX.Element => (
      <MemoryRouter>
        <SessionsTable
          sessions={[{ ...SESSION, rebillStatus: 'manual', manualBilling }]}
          page={1}
          totalPages={1}
          onPageChange={() => undefined}
          timezone="UTC"
          visibility={buildDefaultVisibility(SESSIONS_COLUMNS, false)}
        />
      </MemoryRouter>
    );
    const { rerender } = render(table(true));
    expect(screen.getByText('sessions.manualBilling')).toBeTruthy();
    rerender(table(false));
    expect(screen.queryByText('sessions.manualBilling')).toBeNull();
  });

  it('fits the start and the duration on a Dashboard card (compact)', () => {
    const table = (compact: boolean): React.JSX.Element => (
      <MemoryRouter>
        <SessionsTable
          sessions={[SESSION]}
          page={1}
          totalPages={1}
          onPageChange={() => undefined}
          timezone="UTC"
          visibility={buildDefaultVisibility(SESSIONS_COLUMNS, false)}
          compact={compact}
        />
      </MemoryRouter>
    );
    const { rerender } = render(table(true));
    // The columns of the Sessions page before anyone picks others.
    expect(screen.getAllByRole('columnheader')).toHaveLength(8);
    expect(screen.queryByText('sessions.co2Avoided')).toBeNull();
    expect(screen.getByRole('table').className).toContain('[&_td]:px-2');
    expect(screen.getByTestId('session-charging-point').parentElement?.className).toContain(
      'max-w-60',
    );
    rerender(table(false));
    expect(screen.getByRole('table').className).not.toContain('px-2');
    expect(screen.getByTestId('session-charging-point').parentElement?.className).toContain(
      'max-w-md',
    );
  });
});
