// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { LoadManagement } from '../LoadManagement';

function renderTab(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LoadManagement siteId="site1" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const station = (id: string) => ({
  id,
  stationId: id.toUpperCase(),
  currentDrawKw: 7,
  allocatedLimitKw: 11,
  maxPowerKw: 11,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  limitReserved: true,
  isOnline: true,
  hasActiveSession: true,
});

describe('LoadManagement stations above their limit', () => {
  const reply = (stations: unknown[], isEnabled = true) => ({
    config: { strategy: 'equal_share', isEnabled },
    hierarchy: [],
    stations,
    unboundBreach: null,
  });
  const above = (id: string) => ({
    ...station(id),
    limitStatus: [
      { state: 'waiting_for_reply', severity: 'neutral' },
      { state: 'above_limit', severity: 'error' },
    ],
  });

  it('names each station that draws more than the limit it accepted, in natural order', async () => {
    apiMock.get.mockResolvedValue(reply([above('cs-10'), station('cs-1'), above('cs-2')]));
    renderTab();
    const notice = await screen.findByTestId('above-limit');
    expect(notice.textContent).toContain('loadManagement.aboveLimitTitle');
    expect(
      within(notice)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['CS-2', 'CS-10']);
  });

  it('shows nothing while every station holds its limit or load management is off', async () => {
    apiMock.get.mockResolvedValue(reply([station('cs-1')]));
    renderTab();
    await screen.findAllByText('loadManagement.electricalInfrastructure');
    expect(screen.queryByTestId('above-limit')).toBeNull();
  });
});

describe('LoadManagement unavoidable breach (I1)', () => {
  it('lists each station no limit bounds once, in natural order, and no components', async () => {
    const node = (nodeId: string, nodeName: string, nodeType: string, stationIds: string[]) => ({
      nodeId,
      nodeName,
      nodeType,
      stationIds,
    });
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1')],
      unboundBreach: {
        since: '2026-11-27T10:00:00.000Z',
        nodes: [
          node('cir_1', 'EM4-MASTER-01', 'circuit', ['CS-10']),
          node('unt_10', 'Box 10', 'unit', ['CS-10']),
          node('pnl_1', 'Main Distribution Board', 'panel', ['CS-2', 'CS-10']),
          node('unt_2', 'Box 2', 'unit', ['CS-10']),
          node('tfm_1', 'Utility Transformer', 'transformer', ['CS-1', 'CS-2', 'CS-10']),
          node('unt_1', 'Box 1', 'unit', ['CS-10']),
        ],
      },
    });
    renderTab();

    const notice = await screen.findByTestId('unbound-breach');
    expect(notice.textContent).toContain('loadManagement.unboundBreachTitle');
    expect(notice.textContent).toContain('loadManagement.unboundBreachLead');
    expect(notice.textContent).not.toContain('loadManagement.unboundBreachWhy');
    const list = within(notice).getByTestId('unbound-breach-stations');
    expect(list.className).toContain('list-disc');
    expect(
      within(list)
        .getAllByTestId('unbound-breach-station')
        .map((li) => li.textContent),
    ).toEqual(['CS-1', 'CS-2', 'CS-10']);
    expect(notice.textContent).not.toContain('Utility Transformer');
    expect(notice.textContent).not.toContain('Box 1');
    const panel = notice.closest('[data-testid="tab-panel"]');
    expect(panel?.textContent).toContain('loadManagement.electricalInfrastructure');
    expect(panel?.textContent).not.toContain('loadManagement.electricalSafetyTitle');
  });

  it('names each unconfirmed EVSE with its reason, not the whole station (issue 76)', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1')],
      unboundBreach: {
        since: '2026-12-07T10:00:00.000Z',
        nodes: [
          { nodeId: 'cir_1', nodeName: 'EM4', nodeType: 'circuit', stationIds: ['EM4-1', 'CS-9'] },
        ],
        stations: [
          {
            stationId: 'EM4-1',
            limits: [
              { evseNumber: 14, reason: 'late_answer' },
              { evseNumber: 3, reason: 'above_accepted_limit' },
              { evseNumber: 5, reason: 'limit_reset' },
              { evseNumber: 6, reason: 'refused' },
              { evseNumber: 7, reason: 'never_sent' },
              { evseNumber: 8, reason: 'clear_not_answered' },
            ],
          },
          { stationId: 'CS-9', limits: [{ evseNumber: null, reason: 'foreign_profile' }] },
        ],
      },
    });
    renderTab();

    const notice = await screen.findByTestId('unbound-breach');
    const lists = within(notice).getAllByTestId('unbound-breach-limits');
    const lines = (i: number): string[] =>
      [...(lists[i]?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
    // CS-9 first (natural order), its station limit and reason.
    expect(lines(0)).toEqual([
      'loadManagement.unboundBreachLimit {"limit":"loadManagement.unboundBreachStationLimit","reason":"loadManagement.limitStatus.other_limit_found.label"}',
    ]);
    // EM4-1: one line per EVSE in EVSE order, each with its own reason.
    expect(lines(1)).toEqual(
      [
        // A car above its accepted limit and a limit never sent have their own labels.
        [3, 'breachReasons.aboveAcceptedLimit'],
        // A reset limit names the reboot, clear or settings change.
        [5, 'limitStatus.resetCause'],
        // The others are named by the shared station limit state.
        [6, 'limitStatus.refused_retrying.label'],
        [7, 'breachReasons.notSentYet'],
        [8, 'limitStatus.no_reply_retrying.label'],
        [14, 'limitStatus.no_reply_retrying.label'],
      ].map(
        ([evse, key]) =>
          `loadManagement.unboundBreachLimit {"limit":"loadManagement.unboundBreachEvse {\\"evse\\":${String(evse)}}","reason":"loadManagement.${String(key)}"}`,
      ),
    );
    expect(notice.textContent).not.toContain('cannot constrain');
  });

  it('says the limit is not sent yet for a station without detail (an earlier API)', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1')],
      unboundBreach: {
        since: '2026-12-07T10:00:00.000Z',
        nodes: [{ nodeId: 'cir_1', nodeName: 'C', nodeType: 'circuit', stationIds: ['CS-1'] }],
      },
    });
    renderTab();
    const notice = await screen.findByTestId('unbound-breach');
    expect(within(notice).getByTestId('unbound-breach-limits').textContent).toBe(
      'loadManagement.breachReasons.notSentYet',
    );
  });

  it('shows nothing without a breach', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1')],
      unboundBreach: null,
    });
    renderTab();

    await screen.findByTestId('load-management-safety-notice');
    expect(screen.queryByTestId('unbound-breach')).toBeNull();
  });
});
