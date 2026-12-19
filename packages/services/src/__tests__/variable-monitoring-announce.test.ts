// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db, siteRows, announceCsmsEvent } = vi.hoisted(() => {
  const siteRows: Array<{ siteId: string | null }> = [];
  const db = {
    select: vi.fn(() => ({ from: () => ({ where: () => Promise.resolve(siteRows) }) })),
  };
  return { db, siteRows, announceCsmsEvent: vi.fn() };
});

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  db,
}));
vi.mock('@evtivity/lib/csms-event-announcer', () => ({ announceCsmsEvent }));

const { announceMonitoringRulesChange } = await import('../variable-monitoring.js');

beforeEach(() => {
  siteRows.length = 0;
  announceCsmsEvent.mockClear();
});

describe('announceMonitoringRulesChange', () => {
  it('announces the station with its site, ids only', async () => {
    siteRows.push({ siteId: 'site_1' });
    await announceMonitoringRulesChange('sta_1');
    expect(announceCsmsEvent).toHaveBeenCalledWith('station.monitoringRules:sta_1', {
      eventType: 'station.monitoringRules',
      stationId: 'sta_1',
      siteId: 'site_1',
      sessionId: null,
    });
  });

  it('never throws when the site lookup fails', async () => {
    db.select.mockImplementationOnce(() => {
      throw new Error('db down');
    });
    await expect(announceMonitoringRulesChange('sta_1')).resolves.toBeUndefined();
    expect(announceCsmsEvent).not.toHaveBeenCalled();
  });
});
