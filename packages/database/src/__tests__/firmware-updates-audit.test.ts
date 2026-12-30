// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const events: string[] = [];
const writeAudit = vi.fn((_table: unknown, row: { action: string }) => {
  events.push(row.action);
  return Promise.resolve();
});
vi.mock('../lib/audit.js', () => ({ writeAudit }));

const {
  applyFirmwareCampaignStationStatus,
  completeFirmwareCampaignIfDone,
  failTimedOutFirmwareUpdates,
  rejectFirmwareUpdate,
} = await import('../lib/firmware-updates.js');

const ACTOR = { actor: 'system' as const, actorLabel: 'test' };

/** The client whose every statement returns one row; a transaction ends with `end`. */
function client(end: 'commit' | 'rollback', completes = true): never {
  const query = (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    const row = { id: 1, station_id: 'sta_1', campaign_id: 'fwc_1', site_id: null };
    const completing = text.includes('UPDATE firmware_campaigns');
    if (completing) events.push('complete');
    const found = !completing || completes;
    return Promise.resolve(Object.assign(found ? [row] : [], { count: found ? 1 : 0 }));
  };
  const sql = Object.assign(query, {
    json: (value: unknown) => value,
    begin: async (run: (tx: unknown) => Promise<unknown>) => {
      const result = await run(sql);
      events.push(end);
      if (end === 'rollback') throw new Error('connection lost');
      return result;
    },
  });
  return sql as never;
}

const reject = (sql: never) =>
  rejectFirmwareUpdate(sql, {
    stationUuid: 'sta_1',
    requestId: 7,
    reasonCode: 'Rejected',
    ...ACTOR,
  });
const timeOut = (sql: never) => failTimedOutFirmwareUpdates(sql, { graceMs: 60_000, ...ACTOR });

beforeEach(() => {
  events.length = 0;
  writeAudit.mockClear();
});

describe('the completion of a firmware campaign', () => {
  it.each([
    ['a refused update', reject],
    ['an update that timed out', timeOut],
  ])('%s: follows the commit, and a rollback completes none', async (_name, run) => {
    await run(client('commit'));
    // Before the commit, two stations that finish together would each see the other one open.
    expect(events).toEqual(['commit', 'complete', 'completed']);
    expect(writeAudit.mock.calls[0]?.[1]).toMatchObject({ entityId: 'fwc_1', ...ACTOR });

    events.length = 0;
    // A sweep leaves the failed one to its next run instead of throwing.
    const failed = run(client('rollback'));
    if (run === timeOut) expect(await failed).toEqual([]);
    else await expect(failed).rejects.toThrow('connection lost');
    expect(events).toEqual(['rollback']);
  });

  it('is written once by the calls outside a transaction, and only for a completed campaign', async () => {
    const change = { campaignId: 'fwc_1', stationUuid: 'sta_1', status: 'installed' as const };
    await applyFirmwareCampaignStationStatus(client('commit'), { ...change, ...ACTOR });
    await completeFirmwareCampaignIfDone(client('commit'), 'fwc_1', ACTOR);
    expect(events).toEqual(['complete', 'completed', 'complete', 'completed']);

    events.length = 0;
    await applyFirmwareCampaignStationStatus(client('commit', false), { ...change, ...ACTOR });
    await reject(client('commit', false));
    expect(events).toEqual(['complete', 'commit', 'complete']);
  });
});
