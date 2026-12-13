// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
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

import { TOKENS_COLUMNS, TokensTable, type Token } from '@/components/TokensTable';
import { buildDefaultVisibility } from '@/lib/column-visibility';
import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';

// Read access to every page, so the links render as links.
beforeEach(signInReadEverything);
afterEach(signOutTestViewer);

const TOKENS: Token[] = [
  {
    id: 'tok_internal_1',
    driverId: 'drv_1',
    driverFirstName: 'Ada',
    driverLastName: 'Lovelace',
    idToken: 'RFID-0001',
    tokenType: 'ISO14443',
    label: 'Blue fob',
    isActive: true,
    expiresAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
  },
  {
    id: 'tok_internal_2',
    driverId: null,
    fleetId: 'flt_internal_1',
    fleetName: 'Acme Vans',
    idToken: 'RFID-0002',
    tokenType: 'ISO14443',
    label: null,
    isActive: true,
    expiresAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
  },
];

function renderTable(tokens: Token[] = TOKENS): void {
  render(
    <MemoryRouter>
      <TokensTable
        tokens={tokens}
        page={1}
        totalPages={1}
        onPageChange={() => undefined}
        timezone="UTC"
        visibility={buildDefaultVisibility(TOKENS_COLUMNS, false)}
      />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe('TokensTable', () => {
  it('has a Label column after the RFID card value, shown by default on desktop and phones', () => {
    const keys = TOKENS_COLUMNS.map((c) => c.key);
    expect(keys.indexOf('label')).toBe(keys.indexOf('token') + 1);
    expect(keys).not.toContain('tokenId');
    expect(buildDefaultVisibility(TOKENS_COLUMNS, false)['label']).toBe(true);
    expect(buildDefaultVisibility(TOKENS_COLUMNS, true)['label']).toBe(true);
  });

  it('shows the label in its own cell, empty for a card without one, and no internal id', () => {
    renderTable();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers.slice(0, 2)).toEqual(['tokens.token', 'tokens.label']);
    const first = screen.getByTestId('token-row-tok_internal_1');
    expect(within(first).getByTestId('token-label-cell').textContent).toBe('Blue fob');
    const second = screen.getByTestId('token-row-tok_internal_2');
    expect(within(second).getByTestId('token-label-cell').textContent).toBe('');
    expect(document.body.textContent).not.toContain('tok_internal_1');
  });

  it('shows the RFID card value as plain text that opens the row, with no copy control', () => {
    renderTable();
    const first = screen.getByTestId('token-row-tok_internal_1');
    const cell = within(first).getByText('RFID-0001');
    expect(cell.tagName).toBe('TD');
    expect(cell.className).toContain('text-link');
    expect(within(first).queryByRole('button')).toBeNull();
  });

  it('names the fleet that owns a card in a Fleet column, linked to the fleet', () => {
    renderTable();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toContain('tokens.fleet');
    const fleetCard = screen.getByTestId('token-row-tok_internal_2');
    const link = within(fleetCard).getByRole('link', { name: 'Acme Vans' });
    expect(link.getAttribute('href')).toBe('/fleets/flt_internal_1');
    expect(document.body.textContent).not.toContain('flt_internal_1');
  });

  // Without drivers:read the API sends the driver id with null names.
  it('shows an assigned driver without a name as an unnamed driver, not as unassigned', () => {
    const [assigned, fleetCard] = TOKENS;
    if (assigned == null || fleetCard == null) throw new Error('fixture missing');
    renderTable([{ ...assigned, driverFirstName: null, driverLastName: null }, fleetCard]);
    const first = screen.getByTestId('token-row-tok_internal_1');
    expect(within(first).getByTestId('token-driver-unnamed').textContent).toBe(
      'common.unnamedDriver',
    );
    expect(within(first).queryByText('tokens.unassigned')).toBeNull();
    expect(within(first).queryByRole('link', { name: /drv_1/ })).toBeNull();
    expect(document.body.textContent).not.toContain('drv_1');
  });
});
