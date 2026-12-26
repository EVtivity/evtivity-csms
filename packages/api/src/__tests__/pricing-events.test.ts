// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  addJob: vi.fn(),
  isRoamingEnabled: vi.fn(),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({ getPubSub: () => ({ publish: mocks.publish }) }));
// Station screen repushes are station-messages jobs the API adds itself.
vi.mock('@evtivity/lib/job-queues', () => ({
  jobQueue: () => ({ add: mocks.addJob, addBulk: vi.fn() }),
}));
vi.mock('@evtivity/database', () => ({ isRoamingEnabled: mocks.isRoamingEnabled }));

const { publishPricingChanged, stationMessageRepushScope } =
  await import('../lib/pricing-events.js');

function repushes(): unknown[] {
  return mocks.addJob.mock.calls
    .filter(([name]) => name === 'station-message-repush')
    .map(([, data]) => data as unknown);
}

function ocpiPushes(): unknown[] {
  return mocks.publish.mock.calls
    .filter(([channel]) => channel === 'ocpi_push')
    .map(([, payload]) => JSON.parse(payload as string) as unknown);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isRoamingEnabled.mockResolvedValue(true);
});

describe('publishPricingChanged', () => {
  it('asks the OCPI server to push the tariffs generated from a changed tariff', async () => {
    await publishPricingChanged({
      pricingGroupId: 'pgr_1',
      tariffId: 'trf_1',
      action: 'tariff.updated',
    });
    expect(ocpiPushes()).toEqual([{ type: 'tariff', tariffId: 'trf_1', pricingGroupId: 'pgr_1' }]);
  });

  it('pushes every published tariff after a holiday change', async () => {
    await publishPricingChanged({ pricingGroupId: null, action: 'holiday.changed' });
    expect(ocpiPushes()).toEqual([{ type: 'tariff', tariffId: null, pricingGroupId: null }]);
  });

  it('does not push for changes that do not alter a published tariff', async () => {
    await publishPricingChanged({ pricingGroupId: 'pgr_1', action: 'group.created' });
    await publishPricingChanged({ pricingGroupId: 'pgr_1', action: 'assignment.changed' });
    expect(ocpiPushes()).toEqual([]);
  });

  it('pushes the location of a site or station that got another pricing group', async () => {
    const assigned = { pricingGroupId: 'pgr_1', action: 'assignment.changed' as const };
    await publishPricingChanged({ ...assigned, siteId: 'sit_1', stationId: 'sta_1' });
    // A driver's or fleet's group changes no connector.
    await publishPricingChanged({ ...assigned, driverId: 'drv_1' });
    expect(ocpiPushes()).toEqual([{ type: 'location', siteId: 'sit_1' }]);
  });

  it('does not push while roaming is disabled', async () => {
    mocks.isRoamingEnabled.mockResolvedValue(false);
    await publishPricingChanged({ pricingGroupId: 'pgr_1', action: 'group.updated' });
    expect(ocpiPushes()).toEqual([]);
    expect(mocks.publish).toHaveBeenCalledWith('csms_events', expect.any(String));
  });

  it('keeps going when a publish fails', async () => {
    mocks.publish.mockRejectedValue(new Error('redis down'));
    await expect(
      publishPricingChanged({ pricingGroupId: 'pgr_1', action: 'tariff.created' }),
    ).resolves.toBeUndefined();
  });

  it('re-renders the station screens a pricing change can alter', async () => {
    mocks.publish.mockResolvedValue(undefined);
    await publishPricingChanged({ pricingGroupId: 'pgr_1', action: 'tariff.updated' });
    await publishPricingChanged({
      pricingGroupId: 'pgr_1',
      action: 'assignment.changed',
      siteId: 'sit_1',
    });
    await publishPricingChanged({ pricingGroupId: 'pgr_1', action: 'group.created' });
    expect(repushes()).toEqual([{ pricingGroupId: 'pgr_1' }, { siteId: 'sit_1' }]);
  });
});

describe('stationMessageRepushScope', () => {
  it('narrows to the group, the site, or the station', () => {
    expect(stationMessageRepushScope({ pricingGroupId: 'g', action: 'tariff.created' })).toEqual({
      pricingGroupId: 'g',
    });
    expect(stationMessageRepushScope({ pricingGroupId: 'g', action: 'group.updated' })).toEqual({
      pricingGroupId: 'g',
    });
    expect(
      stationMessageRepushScope({ pricingGroupId: 'g', action: 'assignment.changed', siteId: 's' }),
    ).toEqual({ siteId: 's' });
    expect(
      stationMessageRepushScope({
        pricingGroupId: 'g',
        action: 'assignment.changed',
        stationId: 'st',
      }),
    ).toEqual({ stationId: 'st' });
  });

  it('re-renders every station after a group delete or a holiday change', () => {
    expect(stationMessageRepushScope({ pricingGroupId: 'g', action: 'group.deleted' })).toEqual({});
    expect(stationMessageRepushScope({ pricingGroupId: null, action: 'holiday.changed' })).toEqual(
      {},
    );
    expect(stationMessageRepushScope({ pricingGroupId: null, action: 'tariff.updated' })).toEqual(
      {},
    );
  });

  it('skips changes that cannot alter a station screen', () => {
    expect(stationMessageRepushScope({ pricingGroupId: 'g', action: 'group.created' })).toBeNull();
    expect(
      stationMessageRepushScope({ pricingGroupId: 'g', action: 'assignment.changed' }),
    ).toBeNull();
  });
});
