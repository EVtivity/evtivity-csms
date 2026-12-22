// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The operator's mobile app builds (one per brand, `brands/` in the mobile
 * repo). The API accepts a 3D Secure return URL from the app only when it
 * leads back to one of these apps (plan P10 Part E):
 *
 * - `mobile.app.urlSchemes`: custom URL schemes of the app builds (the brand
 *   `scheme`, default `evtivity`). iOS returns to `<scheme>://...`.
 * - `mobile.app.androidPackageNames`: Android application ids (the brand
 *   `androidPackage`, default `com.evtivity.driver`). The Adyen Android SDK
 *   returns to `adyencheckout://<application id>`.
 *
 * The cached reader is `getMobileAppConfig()` in `@evtivity/database`.
 *
 * Portal links that open the app (iOS Universal Links, Android App Links) on
 * the portal domain. The API serves the two association files from them
 * (`GET /.well-known/apple-app-site-association`, `/.well-known/assetlinks.json`):
 *
 * - `mobile.app.iosAppIds`: `<Apple team id>.<bundle id>` of each iOS build.
 * - `mobile.app.androidAppLinks`: `{ packageName, sha256CertFingerprints }` of
 *   each Android build (the signing certificates Android verifies).
 *
 * Their cached reader is `getMobileAppLinkConfig()` in `@evtivity/database`.
 * All four values are public build identifiers, never secrets.
 */
export const MOBILE_APP_URL_SCHEMES_KEY = 'mobile.app.urlSchemes';
export const MOBILE_APP_ANDROID_PACKAGES_KEY = 'mobile.app.androidPackageNames';
export const MOBILE_APP_IOS_APP_IDS_KEY = 'mobile.app.iosAppIds';
export const MOBILE_APP_ANDROID_APP_LINKS_KEY = 'mobile.app.androidAppLinks';

export interface MobileAppConfig {
  urlSchemes: string[];
  androidPackageNames: string[];
}

export interface AndroidAppLink {
  packageName: string;
  sha256CertFingerprints: string[];
}

export interface MobileAppLinkConfig {
  iosAppIds: string[];
  androidAppLinks: AndroidAppLink[];
}

// RFC 3986 scheme. Browser schemes are refused: a return URL with them would
// leave the app. adyencheckout is the Adyen Android SDK scheme, accepted only
// with a listed application id.
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;
const RESERVED_SCHEMES = new Set([
  'http',
  'https',
  'javascript',
  'data',
  'file',
  'about',
  'blob',
  'adyencheckout',
]);
// Android application id: at least two segments, each starting with a letter.
const PACKAGE_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

export function isAppUrlScheme(value: string): boolean {
  return SCHEME_PATTERN.test(value) && !RESERVED_SCHEMES.has(value);
}

export function isAndroidPackageName(value: string): boolean {
  return PACKAGE_PATTERN.test(value);
}

// Apple app id: the 10 character team id, a dot, then the bundle id.
const IOS_APP_ID_PATTERN = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// SHA-256 certificate fingerprint: 32 hex bytes separated by colons.
const SHA256_FINGERPRINT_PATTERN = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

export function isIosAppId(value: string): boolean {
  return IOS_APP_ID_PATTERN.test(value);
}

export function isSha256CertFingerprint(value: string): boolean {
  return SHA256_FINGERPRINT_PATTERN.test(value);
}

export function isMobileAppSettingKey(key: string): boolean {
  return (
    key === MOBILE_APP_URL_SCHEMES_KEY ||
    key === MOBILE_APP_ANDROID_PACKAGES_KEY ||
    key === MOBILE_APP_IOS_APP_IDS_KEY ||
    key === MOBILE_APP_ANDROID_APP_LINKS_KEY
  );
}

/**
 * Normalizes a stored or submitted value of one of the two keys: an array of
 * valid, unique entries (schemes trimmed and lowercased, ids trimmed). Null
 * when the value is not an array of valid strings.
 */
export function parseMobileAppList(key: string, value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const isScheme = key === MOBILE_APP_URL_SCHEMES_KEY;
  const isAppId = key === MOBILE_APP_IOS_APP_IDS_KEY;
  const valid = isScheme ? isAppUrlScheme : isAppId ? isIosAppId : isAndroidPackageName;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const entry = isScheme ? item.trim().toLowerCase() : item.trim();
    if (!valid(entry)) return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/**
 * Normalizes `mobile.app.androidAppLinks`: an array of unique package names,
 * each with at least one unique fingerprint (trimmed, uppercased). Null when
 * any entry is invalid.
 */
export function parseAndroidAppLinks(value: unknown): AndroidAppLink[] | null {
  if (!Array.isArray(value)) return null;
  const out: AndroidAppLink[] = [];
  for (const item of value) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) return null;
    const { packageName, sha256CertFingerprints } = item as Record<string, unknown>;
    if (typeof packageName !== 'string' || !isAndroidPackageName(packageName.trim())) return null;
    if (!Array.isArray(sha256CertFingerprints) || sha256CertFingerprints.length === 0) return null;
    const prints: string[] = [];
    for (const print of sha256CertFingerprints) {
      if (typeof print !== 'string') return null;
      const entry = print.trim().toUpperCase();
      if (!isSha256CertFingerprint(entry)) return null;
      if (!prints.includes(entry)) prints.push(entry);
    }
    const name = packageName.trim();
    if (out.some((link) => link.packageName === name)) return null;
    out.push({ packageName: name, sha256CertFingerprints: prints });
  }
  return out;
}

/** Normalizes the value of any `mobile.app.*` key; null when invalid. */
export function parseMobileAppSetting(key: string, value: unknown): unknown[] | null {
  if (key === MOBILE_APP_ANDROID_APP_LINKS_KEY) return parseAndroidAppLinks(value);
  return parseMobileAppList(key, value);
}
