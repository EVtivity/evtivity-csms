// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import type { TFunction } from 'i18next';

vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'Asia/Tokyo' }));

import {
  EMPTY_FIRMWARE_DELIVERY,
  firmwareDeliveryPayload,
  firmwareDeliveryValue,
  getFirmwareDeliveryErrors,
} from '../FirmwareDeliveryFields.js';

const t = ((key: string) => key) as unknown as TFunction;
const ZONE = 'Asia/Tokyo';
const NOW = new Date('2029-12-31T15:00:00Z');

describe('getFirmwareDeliveryErrors', () => {
  it('accepts empty fields and values in range', () => {
    expect(getFirmwareDeliveryErrors(EMPTY_FIRMWARE_DELIVERY, t, ZONE, NOW)).toEqual({});
    expect(
      getFirmwareDeliveryErrors(
        { retries: '0', retryInterval: '86400', installDateTime: '2030-01-02T03:00' },
        t,
        ZONE,
        NOW,
      ),
    ).toEqual({});
  });

  it('refuses out of range, fractional and past values', () => {
    expect(
      getFirmwareDeliveryErrors(
        { retries: '101', retryInterval: '1.5', installDateTime: '2029-12-31T23:00' },
        t,
        ZONE,
        NOW,
      ),
    ).toEqual({
      retries: 'firmwareCampaigns.invalidRetries',
      retryInterval: 'firmwareCampaigns.invalidRetryInterval',
      installDateTime: 'firmwareCampaigns.installInPast',
    });
    expect(
      getFirmwareDeliveryErrors({ ...EMPTY_FIRMWARE_DELIVERY, retryInterval: '0' }, t, ZONE, NOW),
    ).toEqual({ retryInterval: 'firmwareCampaigns.invalidRetryInterval' });
  });
});

describe('firmwareDeliveryPayload', () => {
  it('leaves empty fields out on create and clears them on edit', () => {
    expect(firmwareDeliveryPayload(EMPTY_FIRMWARE_DELIVERY, false, ZONE)).toEqual({});
    expect(firmwareDeliveryPayload(EMPTY_FIRMWARE_DELIVERY, true, ZONE)).toEqual({
      retries: null,
      retryInterval: null,
      installDateTime: null,
    });
  });

  it('sends numbers and an ISO install time', () => {
    const payload = firmwareDeliveryPayload(
      { retries: '3', retryInterval: '600', installDateTime: '2030-01-02T03:00' },
      false,
      ZONE,
    );
    expect(payload.retries).toBe(3);
    expect(payload.retryInterval).toBe(600);
    expect(payload.installDateTime).toBe('2030-01-01T18:00:00.000Z');
  });

  it('round-trips a stored campaign into the form', () => {
    const value = firmwareDeliveryValue(
      { retries: 0, retryInterval: null, installDateTime: '2030-01-01T18:00:30.000Z' },
      ZONE,
    );
    expect(value).toEqual({ retries: '0', retryInterval: '', installDateTime: '2030-01-02T03:00' });
    expect(
      firmwareDeliveryPayload(value, true, ZONE, '2030-01-01T18:00:30.000Z').installDateTime,
    ).toBe('2030-01-01T18:00:30.000Z');
  });
});
