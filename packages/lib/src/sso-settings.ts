// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Checks of the single sign-on settings the page and the API share (browser-safe). */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The web address of the identity provider: https, or http on this machine only. */
export function isSsoEntryPoint(value: string): boolean {
  const url = URL.parse(value.trim());
  if (url == null || url.hostname === '') return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
}

const DOMAIN =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** An email domain such as `example.com`, in lower case. */
export function isEmailDomain(value: string): boolean {
  return DOMAIN.test(value);
}

/**
 * Whether a save checks a value: when it changed, or when the save switches single sign-on
 * on. A value of an older version neither stops the save that switches it off nor breaks a
 * setup that runs with it.
 */
export function ssoValueIsChecked(
  save: { enabled: boolean; wasEnabled: boolean },
  changed: boolean,
): boolean {
  return changed || (save.enabled && !save.wasEnabled);
}
