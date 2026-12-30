// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  INSTALL_WHILE_CHARGING_CUSTOM_DATA,
  buildControllerUpdateFirmware,
  buildNativeReleaseLocation,
  CONTROLLER_COMMAND_SYSTEMS,
  CONTROLLER_PACKAGES_VERSION,
  CONTROLLER_RELEASE_PLATFORMS,
  CONTROLLER_UPDATE_PLATFORMS,
  controllerChecksums,
  hasControllerPackages,
  hasControllerSetupPage,
  controllerDownloads,
  controllerInstallCommand,
  isControllerImageReference,
  isControllerReleaseVersion,
  isControllerUpdatePlatform,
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

it('knows which releases have packages', () => {
  expect(CONTROLLER_PACKAGES_VERSION).toBe('0.1.57-beta.4');
  const having = ['0.1.57-beta.4', '0.1.57-beta.10', '0.1.57', '0.1.58-beta.1', '0.2.0', '1.0.0'];
  for (const version of having) expect(hasControllerPackages(version), version).toBe(true);
  const without = ['0.1.57-beta.3', '0.1.56', '0.1.56-beta.9', '0.0.99'];
  // The controller has no alpha, and nothing goes with a development version.
  for (const version of [...without, '0.1.58-alpha.1', '0.1.58-dev', 'dev', '']) {
    expect(hasControllerPackages(version), version).toBe(false);
    expect(controllerDownloads(version), version).toEqual([]);
  }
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
  });

  it('updates Linux controllers only, and offers downloads for every system', () => {
    expect(CONTROLLER_RELEASE_PLATFORMS).toEqual([
      'linux-x64',
      'linux-arm64',
      'win-x64',
      'win-arm64',
      'darwin-arm64',
    ]);
    expect(CONTROLLER_UPDATE_PLATFORMS).toEqual(['linux-x64', 'linux-arm64']);
    expect(isControllerUpdatePlatform('linux-arm64')).toBe(true);
    // Not before their update passed on a real computer.
    for (const none of ['win-x64', 'win-arm64', 'darwin-arm64', '', null, undefined]) {
      expect(isControllerUpdatePlatform(none)).toBe(false);
    }
  });

  it('names the files as the controller builds them', () => {
    // packaging/linux, windows and macos/build.sh; internal check: check-controller-downloads.
    const base =
      'https://github.com/EVtivity/evtivity-local-controller/releases/download/v0.1.57-beta.4/';
    expect(controllerDownloads('0.1.57-beta.4').map((d) => [d.platform, d.format, d.url])).toEqual([
      ['linux-x64', 'deb', `${base}evtivity-lc_0.1.57-beta.4_amd64.deb`],
      ['linux-x64', 'rpm', `${base}evtivity-lc-0.1.57-beta.4-1.x86_64.rpm`],
      ['linux-arm64', 'deb', `${base}evtivity-lc_0.1.57-beta.4_arm64.deb`],
      ['linux-arm64', 'rpm', `${base}evtivity-lc-0.1.57-beta.4-1.aarch64.rpm`],
      ['win-x64', 'exe', `${base}evtivity-lc-0.1.57-beta.4-setup-x64.exe`],
      ['win-arm64', 'exe', `${base}evtivity-lc-0.1.57-beta.4-setup-arm64.exe`],
      ['darwin-arm64', 'pkg', `${base}evtivity-lc-0.1.57-beta.4-arm64.pkg`],
    ]);
    expect(controllerChecksums('0.1.57-beta.4')).toEqual({
      list: `${base}SHA256SUMS`,
      signature: `${base}SHA256SUMS.asc`,
    });
  });

  it('writes a command a shell reads as meant', () => {
    const args = { system: 'linux', version: '0.1.57', code: 'AAAAA-BBBBB' } as const;
    expect(controllerInstallCommand({ ...args, csmsAddress: 'https://csms.example/api' })).toBe(
      'curl -fsSL https://github.com/EVtivity/evtivity-local-controller/releases/download/v0.1.57/install.sh | sudo sh -s -- --version 0.1.57 --csms https://csms.example/api --code AAAAA-BBBBB',
    );
  });

  it('writes the command of each system', () => {
    const command = (system: (typeof CONTROLLER_COMMAND_SYSTEMS)[number], csmsAddress: string) =>
      controllerInstallCommand({ system, version: '0.1.57', csmsAddress, code: 'AAAAA-BBBBB' });
    const address = 'https://csms.example/api';
    expect(CONTROLLER_COMMAND_SYSTEMS.slice(1).map((system) => command(system, address))).toEqual([
      '.\\evtivity-lc-0.1.57-setup-x64.exe /S /CSMS=https://csms.example/api /CODE=AAAAA-BBBBB',
      '.\\evtivity-lc-0.1.57-setup-arm64.exe /S /CSMS=https://csms.example/api /CODE=AAAAA-BBBBB',
      'sudo installer -pkg evtivity-lc-0.1.57-arm64.pkg -target / && sudo evtivity-lc setup --csms https://csms.example/api --code AAAAA-BBBBB',
    ]);
    for (const system of CONTROLLER_COMMAND_SYSTEMS) {
      expect(command(system, 'http://[fd00::1]:7102/a_b')).toMatch(
        /(--csms |\/CSMS=)"http:\/\/\[fd00::1\]:7102\/a_b" /,
      );
      // A command line could read these as its own.
      for (const character of ['&', '$', '`', '"', "'", ' ', '%', ';', '|', '(', '^', '\n', 'ü']) {
        expect(command(system, `https://csms.example/${character}`), character).toBeNull();
      }
    }
  });
});
