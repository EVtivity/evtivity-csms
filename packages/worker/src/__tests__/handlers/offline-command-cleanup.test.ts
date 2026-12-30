// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Logger } from 'pino';
import * as offlineCommandCleanupModule from '../../handlers/offline-command-cleanup.js';

// The handler runs a single tagged-template UPDATE ... RETURNING id and reads
// the returned array length. The mock captures the rendered SQL and returns a
// configurable array of expired rows.
const {
  mockClient,
  lastQuery,
  mockReject,
  mockFailTimedOut,
  mockEndCancelled,
  mockEndLost,
  mockCompleteFinished,
  mockDispatchUnsent,
  mockPublish,
} = vi.hoisted(() => {
  const lastQuery: { sql: string | null } = { sql: null };
  const mockClient = vi.fn((strings: TemplateStringsArray, ..._values: unknown[]) => {
    lastQuery.sql = strings.join('?');
    return Promise.resolve(mockClient.rows);
  }) as ReturnType<typeof vi.fn> & { rows: unknown[] };
  mockClient.rows = [];
  const mockReject = vi.fn().mockResolvedValue(null);
  const mockFailTimedOut = vi.fn().mockResolvedValue([]);
  const mockEndCancelled = vi.fn().mockResolvedValue([]);
  const mockEndLost = vi.fn().mockResolvedValue([]);
  const mockCompleteFinished = vi.fn().mockResolvedValue([]);
  const mockDispatchUnsent = vi.fn().mockResolvedValue([]);
  const mockPublish = vi.fn().mockResolvedValue(undefined);
  return {
    mockClient,
    lastQuery,
    mockReject,
    mockFailTimedOut,
    mockEndCancelled,
    mockEndLost,
    mockCompleteFinished,
    mockDispatchUnsent,
    mockPublish,
  };
});

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: mockPublish }),
}));

vi.mock('@evtivity/database', async () => ({
  ...(await vi.importActual<object>('../../../../database/src/lib/firmware-campaign-notice.js')),
  client: mockClient,
  rejectFirmwareUpdate: mockReject,
  failTimedOutFirmwareUpdates: mockFailTimedOut,
  endCancelledFirmwareCampaignStations: mockEndCancelled,
  endLostFirmwareCommands: mockEndLost,
  completeFinishedFirmwareCampaigns: mockCompleteFinished,
  dispatchUnsentPublishedMembers: mockDispatchUnsent,
}));

function makeLog(): Logger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
}

beforeEach(() => {
  mockClient.mockClear();
  mockReject.mockClear();
  mockReject.mockResolvedValue(null);
  mockFailTimedOut.mockReset();
  mockFailTimedOut.mockResolvedValue([]);
  mockEndCancelled.mockReset();
  mockEndCancelled.mockResolvedValue([]);
  mockEndLost.mockReset();
  mockEndLost.mockResolvedValue([]);
  mockCompleteFinished.mockReset();
  mockCompleteFinished.mockResolvedValue([]);
  mockDispatchUnsent.mockReset();
  mockDispatchUnsent.mockResolvedValue([]);
  mockPublish.mockReset();
  mockPublish.mockResolvedValue(undefined);
  mockClient.rows = [];
  lastQuery.sql = null;
});

describe('offlineCommandCleanupHandler', () => {
  it('ends the unanswered firmware updates after twenty command timeouts (10 minutes)', async () => {
    mockFailTimedOut.mockResolvedValue([
      { stationUuid: 'sta_1', siteId: 'sit_1', campaignId: 'fwc_1', campaignCompleted: true },
      { stationUuid: 'sta_2', siteId: null, campaignId: 'fwc_2', campaignCompleted: false },
    ]);
    const log = makeLog();
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(mockFailTimedOut).toHaveBeenCalledWith(
      mockClient,
      { graceMs: 600_000, actor: 'system', actorLabel: 'Firmware update timeout' },
      log,
    );
    expect(log.info).toHaveBeenCalledWith(
      { count: 2 },
      'Ended firmware updates the station never answered',
    );
    // The same campaign notices as the OCPP projection: completed only for a completed campaign.
    const notices = mockPublish.mock.calls.map((call) => [
      call[0] as string,
      JSON.parse(call[1] as string) as unknown,
    ]);
    expect(notices).toEqual([
      [
        'csms_events',
        {
          eventType: 'firmwareCampaign.stationUpdated',
          stationId: 'sta_1',
          siteId: 'sit_1',
          sessionId: null,
          campaignId: 'fwc_1',
        },
      ],
      [
        'csms_events',
        {
          eventType: 'firmwareCampaign.completed',
          stationId: 'sta_1',
          siteId: 'sit_1',
          sessionId: null,
          campaignId: 'fwc_1',
        },
      ],
      [
        'csms_events',
        {
          eventType: 'firmwareCampaign.stationUpdated',
          stationId: 'sta_2',
          siteId: null,
          sessionId: null,
          campaignId: 'fwc_2',
        },
      ],
    ]);
  });

  it('ends the open stations of cancelled campaigns and goes on when that fails', async () => {
    mockEndCancelled.mockResolvedValueOnce([
      { stationUuid: 'sta_1', siteId: 'sit_1', campaignId: 'fwc_1', campaignCompleted: false },
      { stationUuid: 'sta_2', siteId: null, campaignId: 'fwc_1', campaignCompleted: false },
    ]);
    const log = makeLog();
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(mockEndCancelled).toHaveBeenCalledWith(mockClient, log);
    expect(log.info).toHaveBeenCalledWith(
      { count: 2 },
      'Ended open stations of cancelled campaigns',
    );
    // Open campaign pages refresh.
    expect(
      mockPublish.mock.calls.map((call) => JSON.parse(call[1] as string) as unknown),
    ).toMatchObject([
      { eventType: 'firmwareCampaign.stationUpdated', stationId: 'sta_1', siteId: 'sit_1' },
      { eventType: 'firmwareCampaign.stationUpdated', stationId: 'sta_2', campaignId: 'fwc_1' },
    ]);

    const err = new Error('db down');
    mockEndCancelled.mockRejectedValueOnce(err);
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(log.warn).toHaveBeenCalledWith(
      { err },
      'Failed to end the stations of cancelled campaigns; the next run retries',
    );
    expect(mockFailTimedOut).toHaveBeenCalledTimes(2);
  });

  it('ends the stations whose command was lost, tells the pages, and goes on when that fails', async () => {
    mockEndLost.mockResolvedValueOnce([
      { stationUuid: 'sta_1', siteId: 'sit_1', campaignId: 'fwc_1', campaignCompleted: true },
    ]);
    const log = makeLog();
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(mockEndLost).toHaveBeenCalledWith(mockClient, log);
    expect(
      mockPublish.mock.calls.map((call) => JSON.parse(call[1] as string) as unknown),
    ).toMatchObject([
      { eventType: 'firmwareCampaign.stationUpdated', stationId: 'sta_1' },
      { eventType: 'firmwareCampaign.completed', campaignId: 'fwc_1' },
    ]);

    const err = new Error('db down');
    mockEndLost.mockRejectedValueOnce(err);
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(log.warn).toHaveBeenCalledWith(
      { err },
      'Failed to end the lost firmware commands; the next run retries',
    );
    expect(mockFailTimedOut).toHaveBeenCalledTimes(2);
  });

  it('sends published firmware, then completes finished campaigns, each on its own', async () => {
    mockDispatchUnsent.mockRejectedValueOnce(new Error('redis down'));
    mockCompleteFinished.mockResolvedValueOnce([
      { stationUuid: 'sta_1', siteId: 'sit_1', campaignId: 'fwc_1', campaignCompleted: true },
    ]);
    const log = makeLog();
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(mockDispatchUnsent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ publish: mockPublish }),
      log,
    );
    expect(log.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) as Error },
      'Failed to send published firmware to members; the next run retries',
    );
    expect(
      mockPublish.mock.calls.map((call) => JSON.parse(call[1] as string) as unknown),
    ).toMatchObject([
      { eventType: 'firmwareCampaign.stationUpdated', campaignId: 'fwc_1' },
      { eventType: 'firmwareCampaign.completed', campaignId: 'fwc_1' },
    ]);

    mockCompleteFinished.mockRejectedValueOnce(new Error('db down'));
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);
    expect(log.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) as Error },
      'Failed to complete finished firmware campaigns; the next run retries',
    );
  });

  it('logs a failed timeout sweep and goes on', async () => {
    const err = new Error('db down');
    mockFailTimedOut.mockRejectedValue(err);
    const log = makeLog();
    await expect(offlineCommandCleanupModule.offlineCommandCleanupHandler(log)).resolves.toBe(
      undefined,
    );
    expect(log.warn).toHaveBeenCalledWith(
      { err },
      'Failed to end the unanswered firmware updates; the next run retries',
    );
  });

  it('expires pending commands past expires_at and logs the count', async () => {
    mockClient.rows = [{ id: 'cmd_1' }, { id: 'cmd_2' }, { id: 'cmd_3' }];
    const { offlineCommandCleanupHandler } = offlineCommandCleanupModule;
    const log = makeLog();
    await offlineCommandCleanupHandler(log);

    expect(mockClient).toHaveBeenCalledTimes(1);
    expect(lastQuery.sql).toContain('UPDATE offline_command_queue');
    expect(lastQuery.sql).toContain("status = 'expired'");
    expect(lastQuery.sql).toContain("status = 'pending'");
    expect(lastQuery.sql).toContain('expires_at <= now()');
    expect(lastQuery.sql).toContain('RETURNING q.id');
    expect(log.info).toHaveBeenCalledWith({ count: 3 }, 'Expired stale offline commands');
  });

  it('masks the URL passwords of the payload in the UPDATE that expires the row', async () => {
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(makeLog());
    expect(lastQuery.sql).toMatch(
      /SET status = 'expired',\s+payload = public\.evtivity_mask_url_passwords_jsonb\(q\.payload\)/,
    );
  });

  it('ends an expired queued firmware update so its campaign can complete', async () => {
    mockClient.rows = [
      {
        id: 1,
        action: 'UpdateFirmware',
        payload: { requestId: 77, firmware: { location: 'https://fw' } },
        station_uuid: 'sta_1',
      },
      { id: 2, action: 'Reset', payload: { type: 'Soft' }, station_uuid: 'sta_1' },
      { id: 3, action: 'SignedUpdateFirmware', payload: { requestId: 78 }, station_uuid: null },
    ];
    const log = makeLog();
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);

    expect(mockReject).toHaveBeenCalledTimes(1);
    expect(mockReject).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ stationUuid: 'sta_1', requestId: 77, reasonCode: 'QueueExpired' }),
    );
  });

  it('keeps expiring the other rows when ending one firmware update fails', async () => {
    mockClient.rows = [
      { id: 1, action: 'UpdateFirmware', payload: { requestId: 1 }, station_uuid: 'sta_1' },
      { id: 2, action: 'UpdateFirmware', payload: { requestId: 2 }, station_uuid: 'sta_2' },
    ];
    mockReject.mockRejectedValueOnce(new Error('db down'));
    const log = makeLog();
    await offlineCommandCleanupModule.offlineCommandCleanupHandler(log);

    expect(mockReject).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('does not log when no commands were expired', async () => {
    mockClient.rows = [];
    const { offlineCommandCleanupHandler } = offlineCommandCleanupModule;
    const log = makeLog();
    await offlineCommandCleanupHandler(log);

    expect(mockClient).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
  });
});
