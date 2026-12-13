// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnboundBreachNode } from '@evtivity/load-rules/load-management-rules';

const state = vi.hoisted(() => ({
  recordBreach: vi.fn(),
  dispatch: vi.fn((..._args: unknown[]) => Promise.resolve()),
  queries: [] as string[],
  recipients: [] as Record<string, unknown>[],
}));

vi.mock('@evtivity/database', () => ({
  recordUnboundBreach: state.recordBreach,
  client: (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    state.queries.push(text);
    if (text.includes('FROM sites')) return Promise.resolve([{ name: 'Depot North' }]);
    if (text.includes('FROM charging_stations'))
      return Promise.resolve([{ id: 'sta_2', station_id: 'CS-2' }]);
    return Promise.resolve(state.recipients);
  },
}));

vi.mock('@evtivity/lib', () => ({ dispatchSystemNotification: state.dispatch }));

const { recordAndAlertUnboundBreach, LOAD_MANAGEMENT_HELD_EVENT } =
  await import('../load-management-held-alert.js');

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
const NOW = new Date('2026-11-26T12:00:00.000Z');

describe('recordAndAlertUnboundBreach (I1 unavoidable breach)', () => {
  const nodes: UnboundBreachNode[] = [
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
      { stationId: 'CS-2', siteName: 'Depot North', breachNode: 'Circuit 1' },
      ['/t'],
    );
  });

  it('names a station that holds a profile set outside load management', async () => {
    state.recordBreach.mockResolvedValue(['sta_2']);
    const withReason = nodes.map((n) => ({ ...n, reasons: { sta_2: 'foreign_profile' as const } }));
    await recordAndAlertUnboundBreach('sit_1', withReason, log, ['/t'], NOW);
    expect(state.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      LOAD_MANAGEMENT_HELD_EVENT,
      expect.anything(),
      expect.objectContaining({ breachNode: 'Circuit 1', breachForeignProfile: true }),
      ['/t'],
    );
    // A station counted with no bound gets the no answer text (no flag).
    state.dispatch.mockClear();
    const unbound = nodes.map((n) => ({ ...n, reasons: { sta_2: 'no_answer' as const } }));
    await recordAndAlertUnboundBreach('sit_1', unbound, log, ['/t'], NOW);
    const variables = state.dispatch.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(variables['breachForeignProfile']).toBeUndefined();
  });

  it('alerts nobody when no station joined the recorded breach', async () => {
    state.recordBreach.mockResolvedValue([]);

    await recordAndAlertUnboundBreach('sit_1', nodes, log, ['/t'], NOW);

    expect(state.dispatch).not.toHaveBeenCalled();
  });
});
