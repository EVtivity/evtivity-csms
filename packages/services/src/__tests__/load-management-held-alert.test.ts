// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  recordBreach: vi.fn(),
  dispatch: vi.fn((..._args: unknown[]) => Promise.resolve()),
  queries: [] as string[],
  recipients: [] as Record<string, unknown>[],
}));

vi.mock('@evtivity/database', () => ({
  LOAD_HELD_ALERT_MINUTES: 30,
  claimHeldStationAlerts: state.claim,
  recordUnboundBreach: state.recordBreach,
  client: (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    state.queries.push(text);
    if (text.includes('FROM sites')) return Promise.resolve([{ name: 'Depot North' }]);
    if (text.includes('FROM charging_stations'))
      return Promise.resolve([{ id: 'sta_2', station_id: 'CS-2', load_held_since: null }]);
    return Promise.resolve(state.recipients);
  },
}));

vi.mock('@evtivity/lib', () => ({ dispatchSystemNotification: state.dispatch }));

const { alertHeldStations, recordAndAlertUnboundBreach, LOAD_MANAGEMENT_HELD_EVENT } =
  await import('../load-management-held-alert.js');

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
const NOW = new Date('2026-11-26T12:00:00.000Z');

describe('alertHeldStations (I10)', () => {
  beforeEach(() => {
    state.queries = [];
    state.recipients = [
      {
        id: 'usr_1',
        email: 'ops@example.com',
        phone: null,
        first_name: 'Ana',
        last_name: 'Ops',
        language: 'de',
        timezone: 'Europe/Berlin',
      },
    ];
  });

  it('tells every load management operator of the site once per claimed station', async () => {
    state.claim.mockResolvedValue([
      { id: 'sta_1', stationId: 'CS-1', siteId: 'sit_1', heldSince: '2026-11-26 11:20:00+00' },
    ]);

    const sent = await alertHeldStations('sit_1', log, ['/t'], NOW);

    expect(sent).toBe(1);
    const [, siteId, before] = state.claim.mock.calls[0] as [unknown, string, Date];
    expect(siteId).toBe('sit_1');
    expect(NOW.getTime() - before.getTime()).toBe(30 * 60_000);
    expect(state.queries.some((q) => q.includes("'loadManagement:write'"))).toBe(true);
    expect(state.dispatch).toHaveBeenCalledTimes(1);
    expect(state.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      LOAD_MANAGEMENT_HELD_EVENT,
      expect.objectContaining({ email: 'ops@example.com', language: 'de', userId: 'usr_1' }),
      {
        stationId: 'CS-1',
        siteName: 'Depot North',
        heldSince: '2026-11-26T11:20:00.000Z',
        minutes: 30,
      },
      ['/t'],
    );
  });

  it('sends nothing and logs when the claim fails', async () => {
    state.claim.mockRejectedValue(new Error('db down'));

    expect(await alertHeldStations('sit_1', log, ['/t'], NOW)).toBe(0);
    expect(state.dispatch).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1' }),
      'Held charging station alerts not claimed',
    );
  });
});

describe('recordAndAlertUnboundBreach (I1 unavoidable breach)', () => {
  const nodes = [
    { nodeId: 'cir_1', nodeName: 'Circuit 1', nodeType: 'circuit', stationDbIds: ['sta_2'] },
  ];

  beforeEach(() => {
    state.dispatch.mockClear();
    state.recipients = [
      {
        id: 'usr_1',
        email: 'ops@example.com',
        phone: null,
        first_name: 'Ana',
        last_name: 'Ops',
        language: 'en',
        timezone: 'UTC',
      },
    ];
  });

  it('records the breach and alerts at once for a station that joined it, naming the node', async () => {
    state.recordBreach.mockResolvedValue(['sta_2']);

    await recordAndAlertUnboundBreach('sit_1', nodes, log, ['/t'], NOW);

    expect(state.recordBreach).toHaveBeenCalledWith(expect.anything(), 'sit_1', nodes, NOW);
    expect(state.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      LOAD_MANAGEMENT_HELD_EVENT,
      expect.objectContaining({ userId: 'usr_1' }),
      expect.objectContaining({
        stationId: 'CS-2',
        breachNode: 'Circuit 1',
        heldSince: NOW.toISOString(),
      }),
      ['/t'],
    );
  });

  it('alerts nobody when no station joined the recorded breach', async () => {
    state.recordBreach.mockResolvedValue([]);

    await recordAndAlertUnboundBreach('sit_1', nodes, log, ['/t'], NOW);

    expect(state.dispatch).not.toHaveBeenCalled();
  });
});
