// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';

const applyFirmwareCampaignStationStatus = vi.fn();
vi.mock('../lib/firmware-updates.js', () => ({
  applyFirmwareCampaignStationStatus: (...a: unknown[]) => applyFirmwareCampaignStationStatus(...a),
}));

import {
  failFirmwarePublicationMembers,
  isFailedFirmwarePublicationStatus,
  publicationHttpsLocation,
  recordFirmwarePublicationStatus,
} from '../lib/firmware-campaign-publications.js';

function recordingSql(rows: unknown[]): {
  sql: postgres.Sql;
  texts: string[];
  values: unknown[][];
} {
  const texts: string[] = [];
  const values: unknown[][] = [];
  const fn = vi.fn((strings: unknown, ...args: unknown[]) => {
    if (Array.isArray(strings) && 'raw' in strings) {
      texts.push((strings as TemplateStringsArray).join('?'));
      values.push(args);
      return Promise.resolve(rows);
    }
    return strings;
  });
  return { sql: fn as unknown as postgres.Sql, texts, values };
}

describe('publicationHttpsLocation', () => {
  it('takes the first https URI of the reported list', () => {
    expect(
      publicationHttpsLocation([
        'ftp://lc01.site.example/fw.bin',
        'https://lc01.site.example:8443/firmware/abc/fw.bin',
      ]),
    ).toBe('https://lc01.site.example:8443/firmware/abc/fw.bin');
  });

  it('refuses plain http, garbage and an oversize URI', () => {
    expect(publicationHttpsLocation(['http://lc01.site.example/fw.bin'])).toBeNull();
    expect(publicationHttpsLocation(['not a url', 5])).toBeNull();
    expect(publicationHttpsLocation([`https://lc.example/${'a'.repeat(2000)}`])).toBeNull();
    expect(publicationHttpsLocation(undefined)).toBeNull();
  });
});

describe('recordFirmwarePublicationStatus', () => {
  it('ignores Idle without a query', async () => {
    const { sql, texts } = recordingSql([]);
    const change = await recordFirmwarePublicationStatus(sql, {
      controllerStationId: 'sta_lc',
      requestId: 1,
      status: 'Idle',
      location: null,
    });
    expect(change).toBeNull();
    expect(texts).toHaveLength(0);
  });

  it('records Published with the https location and only on an open row', async () => {
    const { sql, texts, values } = recordingSql([
      { id: 3, campaign_id: 'fwc_1', status: 'Published', location: 'https://lc/x' },
    ]);
    const change = await recordFirmwarePublicationStatus(sql, {
      controllerStationId: 'sta_lc',
      requestId: 9,
      status: 'Published',
      location: ['https://lc/x'],
    });
    expect(change).toEqual({
      id: 3,
      campaignId: 'fwc_1',
      status: 'Published',
      location: 'https://lc/x',
    });
    expect(texts[0]).toContain('status NOT IN');
    expect(values[0]?.slice(0, 2)).toEqual(['Published', 'https://lc/x']);
  });

  it('records a Published report without an https location as PublishFailed', async () => {
    const { sql, values } = recordingSql([]);
    await recordFirmwarePublicationStatus(sql, {
      controllerStationId: 'sta_lc',
      requestId: 9,
      status: 'Published',
      location: ['http://lc/x'],
    });
    expect(values[0]?.slice(0, 2)).toEqual(['PublishFailed', null]);
  });
});

describe('failFirmwarePublicationMembers', () => {
  beforeEach(() => {
    applyFirmwareCampaignStationStatus.mockReset();
  });

  it('fails each waiting member through the campaign station writer', async () => {
    const { sql, texts } = recordingSql([
      { station_id: 'sta_a', site_id: 'sit_1' },
      { station_id: 'sta_b', site_id: null },
    ]);
    applyFirmwareCampaignStationStatus
      .mockResolvedValueOnce({ changed: true, campaignCompleted: false })
      .mockResolvedValueOnce({ changed: true, campaignCompleted: true });
    const failed = await failFirmwarePublicationMembers(sql, {
      publicationId: 3,
      campaignId: 'fwc_1',
      errorInfo: 'InvalidChecksum',
    });
    expect(texts[0]).toContain('dispatched_at IS NULL');
    expect(applyFirmwareCampaignStationStatus).toHaveBeenCalledWith(
      sql,
      expect.objectContaining({
        campaignId: 'fwc_1',
        stationUuid: 'sta_a',
        status: 'failed',
        errorInfo: 'InvalidChecksum',
      }),
    );
    expect(failed).toEqual([
      { stationUuid: 'sta_a', siteId: 'sit_1', campaignCompleted: false },
      { stationUuid: 'sta_b', siteId: null, campaignCompleted: true },
    ]);
  });
});

describe('isFailedFirmwarePublicationStatus', () => {
  it('names the statuses that fail the members', () => {
    for (const s of [
      'DownloadFailed',
      'InvalidChecksum',
      'PublishFailed',
      'Rejected',
      'CommandFailed',
      'ControllerOffline',
      'ControllerTimeout',
      'CampaignCanceled',
    ]) {
      expect(isFailedFirmwarePublicationStatus(s)).toBe(true);
    }
    for (const s of ['Published', 'Downloading', 'ChecksumVerified', 'Pending']) {
      expect(isFailedFirmwarePublicationStatus(s)).toBe(false);
    }
  });
});
