// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  INSTALL_WHILE_CHARGING_CUSTOM_DATA,
  buildControllerUpdateFirmware,
  isControllerImageReference,
  isFirmwareChecksum,
} from '../local-controller-update.js';

const DIGEST = 'a'.repeat(64);

describe('isControllerImageReference', () => {
  it('accepts an image named by digest', () => {
    expect(
      isControllerImageReference(`ghcr.io/evtivity/evtivity-local-controller@sha256:${DIGEST}`),
    ).toBe(true);
    expect(isControllerImageReference(`registry.local:5000/lc@sha256:${DIGEST}`)).toBe(true);
  });

  it('refuses a tag, a short or upper-case digest and a missing name', () => {
    expect(isControllerImageReference('ghcr.io/evtivity/evtivity-local-controller:v0.2.0')).toBe(
      false,
    );
    expect(isControllerImageReference(`lc@sha256:${'a'.repeat(63)}`)).toBe(false);
    expect(isControllerImageReference(`lc@sha256:${'A'.repeat(64)}`)).toBe(false);
    expect(isControllerImageReference(`@sha256:${DIGEST}`)).toBe(false);
    expect(isControllerImageReference(`lc@sha256:${DIGEST}; rm -rf /`)).toBe(false);
  });

  it('refuses a reference over the location limit', () => {
    expect(isControllerImageReference(`${'a'.repeat(1990)}@sha256:${DIGEST}`)).toBe(false);
  });
});

describe('isFirmwareChecksum', () => {
  it('takes 32 hexadecimal characters only', () => {
    expect(isFirmwareChecksum('0123456789abcdefABCDEF0123456789')).toBe(true);
    expect(isFirmwareChecksum('0123456789abcdef0123456789abcde')).toBe(false);
    expect(isFirmwareChecksum('0123456789abcdef0123456789abcdeg')).toBe(false);
  });
});

describe('buildControllerUpdateFirmware', () => {
  const base = {
    requestId: 7,
    imageReference: `lc@sha256:${DIGEST}`,
    retrieveDateTime: new Date('2026-12-15T10:00:00.000Z'),
  };

  it('carries the image by digest, no signing fields and no customData unless forced', () => {
    const request = buildControllerUpdateFirmware({ ...base, installWhileCharging: false });
    expect(request).toEqual({
      requestId: 7,
      firmware: {
        location: `lc@sha256:${DIGEST}`,
        retrieveDateTime: '2026-12-15T10:00:00.000Z',
      },
    });
    expect('customData' in request).toBe(false);
  });

  it('puts the force flag in the root customData, never in firmware', () => {
    const request = buildControllerUpdateFirmware({ ...base, installWhileCharging: true });
    expect(request['customData']).toEqual({
      vendorId: 'com.evtivity.lc',
      installWhileCharging: true,
    });
    expect((request['firmware'] as Record<string, unknown>)['customData']).toBeUndefined();
    expect(INSTALL_WHILE_CHARGING_CUSTOM_DATA.vendorId).toBe('com.evtivity.lc');
  });
});
