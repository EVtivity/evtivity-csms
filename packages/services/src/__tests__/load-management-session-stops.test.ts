// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import type { ServiceLogger } from '@evtivity/lib';

vi.mock('@evtivity/database', () => ({
  applyStationLimitEvent: vi.fn(),
  client: {},
  db: {},
  stationAuditLog: {},
  writeAudit: vi.fn(),
}));
vi.mock('../ocpp-command.js', () => ({ sendOcppCommandAndWait: vi.fn() }));

const { stopSessionsForFloors } = await import('../load-management-session-stops.js');

const log: ServiceLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const choice = { stationDbId: 's1', stationId: 'S1', sessionId: 'ses-1', transactionId: 'tx-1' };

function ports(recorded: boolean) {
  const events: { type: string; reply?: string }[] = [];
  return {
    events,
    ports: {
      record: vi.fn(async (_id: string, event: { type: string; reply?: string }) => {
        events.push(event);
        return event.type === 'sessionStopSent' ? recorded : true;
      }),
      audit: vi.fn(async () => {}),
      send: vi.fn(async () => 'accepted' as const),
    },
  };
}

describe('stopSessionsForFloors', () => {
  it('records the stop before it audits and sends it, then records the reply', async () => {
    const p = ports(true);
    const { sent, replies } = await stopSessionsForFloors([choice], log, p.ports);
    await Promise.all(replies);
    expect(sent).toEqual([choice]);
    expect(p.ports.audit).toHaveBeenCalledTimes(1);
    expect(p.ports.send).toHaveBeenCalledWith(choice);
    expect(p.events.map((e) => e.type)).toEqual(['sessionStopSent', 'sessionStopReply']);
    expect(p.events[1]?.reply).toBe('accepted');
  });

  it('sends no second stop for a session already recorded', async () => {
    const p = ports(false);
    const { sent } = await stopSessionsForFloors([choice], log, p.ports);
    expect(sent).toEqual([]);
    expect(p.ports.audit).not.toHaveBeenCalled();
    expect(p.ports.send).not.toHaveBeenCalled();
  });

  it('sends nothing when the stop cannot be recorded', async () => {
    const p = ports(true);
    p.ports.record.mockRejectedValueOnce(new Error('db down'));
    const { sent } = await stopSessionsForFloors([choice], log, p.ports);
    expect(sent).toEqual([]);
    expect(p.ports.send).not.toHaveBeenCalled();
  });

  it('records not_sent when the send fails', async () => {
    const p = ports(true);
    p.ports.send.mockRejectedValueOnce(new Error('offline'));
    const { replies } = await stopSessionsForFloors([choice], log, p.ports);
    await Promise.all(replies);
    expect(p.events[1]?.reply).toBe('not_sent');
  });
});
