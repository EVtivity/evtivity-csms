// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';

const db = vi.hoisted(() => ({
  recordFirmwarePublicationStatus: vi.fn(),
  dispatchPublishedFirmwareCampaignMembers: vi.fn(),
  failFirmwarePublicationMembers: vi.fn(),
}));
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...db,
}));

import {
  applyFirmwarePublicationStatus,
  publishFirmwareCommandOutcome,
} from '../server/firmware-publication.js';

const notifyCampaign = vi.fn();
const deps = {
  sql: {} as postgres.Sql,
  pubsub: {} as never,
  logger: { warn: vi.fn() },
  notifyCampaign,
};
const report = { controllerStationId: 'sta_lc', requestId: 4, status: 'x', location: null };

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset();
  notifyCampaign.mockReset();
  db.dispatchPublishedFirmwareCampaignMembers.mockResolvedValue([]);
  db.failFirmwarePublicationMembers.mockResolvedValue([]);
});

describe('applyFirmwarePublicationStatus', () => {
  it('sends the waiting members their update once Published', async () => {
    db.recordFirmwarePublicationStatus.mockResolvedValue({
      id: 5,
      campaignId: 'fwc_1',
      status: 'Published',
      location: 'https://lc/x',
    });
    await applyFirmwarePublicationStatus(deps, { ...report, status: 'Published' });
    expect(db.dispatchPublishedFirmwareCampaignMembers).toHaveBeenCalledWith(
      deps.sql,
      deps.pubsub,
      5,
      deps.logger,
    );
    expect(db.failFirmwarePublicationMembers).not.toHaveBeenCalled();
  });

  it('fails the waiting members on a failed publication and tells the clients', async () => {
    db.recordFirmwarePublicationStatus.mockResolvedValue({
      id: 5,
      campaignId: 'fwc_1',
      status: 'InvalidChecksum',
      location: null,
    });
    db.failFirmwarePublicationMembers.mockResolvedValue([
      { stationUuid: 'sta_a', campaignCompleted: true },
    ]);
    await applyFirmwarePublicationStatus(deps, { ...report, status: 'InvalidChecksum' });
    expect(db.failFirmwarePublicationMembers).toHaveBeenCalledWith(deps.sql, {
      publicationId: 5,
      campaignId: 'fwc_1',
      errorInfo: 'InvalidChecksum',
    });
    expect(notifyCampaign).toHaveBeenCalledWith('sta_a', 'fwc_1', true);
    expect(db.dispatchPublishedFirmwareCampaignMembers).not.toHaveBeenCalled();
  });

  it('does nothing for a progress step or a report on a finished publication', async () => {
    db.recordFirmwarePublicationStatus.mockResolvedValueOnce({
      id: 5,
      campaignId: 'fwc_1',
      status: 'Downloading',
      location: null,
    });
    await applyFirmwarePublicationStatus(deps, { ...report, status: 'Downloading' });
    db.recordFirmwarePublicationStatus.mockResolvedValueOnce(null);
    await applyFirmwarePublicationStatus(deps, { ...report, status: 'DownloadFailed' });
    expect(db.dispatchPublishedFirmwareCampaignMembers).not.toHaveBeenCalled();
    expect(db.failFirmwarePublicationMembers).not.toHaveBeenCalled();
  });
});

describe('publishFirmwareCommandOutcome', () => {
  it('maps a refusal and an OCPP error, and leaves Accepted and timeouts open', () => {
    expect(publishFirmwareCommandOutcome({ response: { status: 'Rejected' } })).toBe('Rejected');
    expect(publishFirmwareCommandOutcome({ error: 'CALLERROR NotSupported: x' })).toBe(
      'CommandFailed',
    );
    expect(publishFirmwareCommandOutcome({ response: { status: 'Accepted' } })).toBeNull();
    expect(publishFirmwareCommandOutcome({})).toBeNull();
  });
});
