// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import * as mobileAppModule from '../mobile-app.js';

describe('parseMobileAppList', () => {
  it('normalizes schemes and refuses browser and reserved schemes', async () => {
    const { parseMobileAppList, MOBILE_APP_URL_SCHEMES_KEY: key } = mobileAppModule;
    expect(parseMobileAppList(key, [' EVtivity ', 'evtivity', 'my-app.v2'])).toEqual([
      'evtivity',
      'my-app.v2',
    ]);
    expect(parseMobileAppList(key, [])).toEqual([]);
    for (const bad of ['https', 'http', 'javascript', 'adyencheckout', '1app', 'a b', '']) {
      expect(parseMobileAppList(key, [bad])).toBeNull();
    }
    expect(parseMobileAppList(key, 'evtivity')).toBeNull();
    expect(parseMobileAppList(key, [42])).toBeNull();
  });

  it('accepts Android application ids only', async () => {
    const { parseMobileAppList, MOBILE_APP_ANDROID_PACKAGES_KEY: key } = mobileAppModule;
    expect(parseMobileAppList(key, ['com.evtivity.driver', 'com.Op_1.app'])).toEqual([
      'com.evtivity.driver',
      'com.Op_1.app',
    ]);
    for (const bad of ['evtivity', 'com..app', '1com.app', 'com.app/x']) {
      expect(parseMobileAppList(key, [bad])).toBeNull();
    }
  });

  it('names the two keys', async () => {
    const { isMobileAppSettingKey } = mobileAppModule;
    expect(isMobileAppSettingKey('mobile.app.urlSchemes')).toBe(true);
    expect(isMobileAppSettingKey('mobile.app.androidPackageNames')).toBe(true);
    expect(isMobileAppSettingKey('mobile.attestation.enabled')).toBe(false);
  });
});

describe('portal link settings', () => {
  const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(':');

  it('accepts iOS app ids only (team id, a dot, a bundle id)', () => {
    const { parseMobileAppList, MOBILE_APP_IOS_APP_IDS_KEY: key } = mobileAppModule;
    expect(
      parseMobileAppList(key, [' ABCDE12345.com.acme.charge ', 'ABCDE12345.com.acme.charge']),
    ).toEqual(['ABCDE12345.com.acme.charge']);
    for (const bad of [
      'com.acme.charge',
      'abcde12345.com.acme',
      'ABCDE1234.com.acme',
      'ABCDE12345.app',
      '',
    ]) {
      expect(parseMobileAppList(key, [bad])).toBeNull();
    }
  });

  it('normalizes Android app links and refuses a bad entry', () => {
    const { parseAndroidAppLinks } = mobileAppModule;
    expect(
      parseAndroidAppLinks([
        { packageName: ' com.acme.charge ', sha256CertFingerprints: [FP, FP.toUpperCase()] },
      ]),
    ).toEqual([{ packageName: 'com.acme.charge', sha256CertFingerprints: [FP.toUpperCase()] }]);
    expect(parseAndroidAppLinks([])).toEqual([]);
    const bad: unknown[] = [
      'com.acme.charge',
      [{ packageName: 'acme', sha256CertFingerprints: [FP] }],
      [{ packageName: 'com.acme.charge', sha256CertFingerprints: [] }],
      [{ packageName: 'com.acme.charge', sha256CertFingerprints: ['AB:CD'] }],
      [{ packageName: 'com.acme.charge', sha256CertFingerprints: [42] }],
      [{ packageName: 'com.acme.charge' }],
      [null],
      [
        { packageName: 'com.acme.charge', sha256CertFingerprints: [FP] },
        { packageName: 'com.acme.charge', sha256CertFingerprints: [FP] },
      ],
    ];
    for (const value of bad) expect(parseAndroidAppLinks(value)).toBeNull();
  });

  it('routes each key to its parser and names the four keys', () => {
    const { parseMobileAppSetting, isMobileAppSettingKey } = mobileAppModule;
    expect(parseMobileAppSetting('mobile.app.androidAppLinks', [])).toEqual([]);
    expect(parseMobileAppSetting('mobile.app.androidAppLinks', ['com.acme.charge'])).toBeNull();
    expect(parseMobileAppSetting('mobile.app.iosAppIds', ['ABCDE12345.com.acme.charge'])).toEqual([
      'ABCDE12345.com.acme.charge',
    ]);
    expect(isMobileAppSettingKey('mobile.app.iosAppIds')).toBe(true);
    expect(isMobileAppSettingKey('mobile.app.androidAppLinks')).toBe(true);
  });
});
