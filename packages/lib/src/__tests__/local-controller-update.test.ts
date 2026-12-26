// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  INSTALL_WHILE_CHARGING_CUSTOM_DATA,
  buildControllerUpdateFirmware,
  buildNativeReleaseLocation,
  CONTROLLER_RELEASE_PLATFORMS,
  hasControllerSetupPage,
  controllerDownloads,
  controllerInstallCommand,
  isControllerImageReference,
  isControllerReleasePlatform,
  isControllerReleaseVersion,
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
    location: `lc@sha256:${DIGEST}`,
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

it('offers no package until a release has one', () => {
  expect(CONTROLLER_RELEASE_PLATFORMS).toEqual([]);
  expect(controllerDownloads('0.1.57')).toEqual([]);
  expect(isControllerReleasePlatform('linux-x64')).toBe(false);
});

it('knows which controllers have the setup page', () => {
  for (const version of ['0.1.57', '0.1.57-beta.1', '0.1.60', '0.2.0', '1.0.0', null, 'dev']) {
    expect(hasControllerSetupPage(version), String(version)).toBe(true);
  }
  for (const version of ['0.1.56', '0.0.99', '0.1.9']) {
    expect(hasControllerSetupPage(version), version).toBe(false);
  }
});

describe('native controller releases', () => {
  const platforms = CONTROLLER_RELEASE_PLATFORMS as string[];
  beforeAll(() => {
    platforms.push('linux-x64', 'linux-arm64');
  });
  afterAll(() => {
    platforms.length = 0;
  });

  it('names the archive of the platform below the address the controller reported', () => {
    expect(
      buildNativeReleaseLocation({
        releaseBaseUrl: null,
        version: '0.1.57',
        platform: 'linux-x64',
      }),
    ).toBe(
      'https://github.com/EVtivity/evtivity-local-controller/releases/download/v0.1.57/evtivity-lc-0.1.57-linux-x64.tar.gz',
    );
    expect(
      buildNativeReleaseLocation({
        releaseBaseUrl: 'https://mirror.example/lc',
        version: '0.1.57-beta.1',
        platform: 'linux-arm64',
      }),
    ).toBe('https://mirror.example/lc/v0.1.57-beta.1/evtivity-lc-0.1.57-beta.1-linux-arm64.tar.gz');
  });

  it('takes versions and platforms of releases only', () => {
    expect(isControllerReleaseVersion('0.1.57')).toBe(true);
    expect(isControllerReleaseVersion('0.1.57-beta.10')).toBe(true);
    for (const bad of ['', 'v0.1.57', '0.1', '0.1.57/..', 'latest', '0.1.57 ']) {
      expect(isControllerReleaseVersion(bad), bad).toBe(false);
    }
    expect(isControllerReleasePlatform('linux-arm64')).toBe(true);
    // Not before a release carries them.
    for (const none of ['win-x64', 'darwin-arm64', null, undefined]) {
      expect(isControllerReleasePlatform(none)).toBe(false);
    }
  });

  it('lists the packages of the platforms the release has', () => {
    expect(controllerDownloads('0.1.57').map((d) => d.url.split('/').at(-1))).toEqual([
      'evtivity-lc_0.1.57_amd64.deb',
      'evtivity-lc-0.1.57-1.x86_64.rpm',
      'evtivity-lc_0.1.57_arm64.deb',
      'evtivity-lc-0.1.57-1.aarch64.rpm',
    ]);
  });

  it('writes a command a shell reads as meant', () => {
    const args = { version: '0.1.57', code: 'AAAAA-BBBBB' };
    expect(controllerInstallCommand({ ...args, csmsAddress: 'https://csms.example/api' })).toBe(
      'curl -fsSL https://github.com/EVtivity/evtivity-local-controller/releases/download/v0.1.57/install.sh | sudo sh -s -- --version 0.1.57 --csms https://csms.example/api --code AAAAA-BBBBB',
    );
    expect(controllerInstallCommand({ ...args, csmsAddress: "https://x/$(id)'" })).toContain(
      "--csms 'https://x/$(id)'\\'''",
    );
  });
});
