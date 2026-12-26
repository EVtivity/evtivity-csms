// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { trimTrailingSlashes } from './trailing-slashes.js';

/** The settings key of the Company Portal URL (Settings > Company). */
export const COMPANY_PORTAL_URL_KEY = 'company.portalUrl';

/** Longest Company Portal URL a save accepts. */
export const PORTAL_URL_MAX_LENGTH = 2048;

export interface PortalUrlRules {
  /** Production: only https, or http on a loopback host. */
  httpsOnly?: boolean;
}

/**
 * The Company Portal URL as a save stores it: '' for empty (links fall back to
 * PORTAL_URL), else an absolute http or https URL with an origin and an
 * optional path, no user info, query or fragment, without a trailing slash.
 * With `httpsOnly` an http URL is refused unless its host is loopback. Null
 * when the value is none of these.
 */
export function normalizePortalUrl(value: unknown, rules: PortalUrlRules = {}): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw === '') return '';
  if (raw.length > PORTAL_URL_MAX_LENGTH) return null;
  const url = URL.parse(raw);
  if (url == null) return null;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname === '' || url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '' || raw.includes('?') || raw.includes('#')) return null;
  const normalized = `${url.origin}${trimTrailingSlashes(url.pathname)}`;
  return portalUrlAllowed(normalized, rules) ? normalized : null;
}

/** Whether a normalized portal URL passes the rules: https, or http on a loopback host. */
export function portalUrlAllowed(value: string, rules: PortalUrlRules = {}): boolean {
  if (rules.httpsOnly !== true) return true;
  return URL.parse(value)?.protocol === 'https:' || isLoopbackPortalUrl(value);
}

/**
 * Whether a portal URL points at this machine only (localhost, 127.0.0.0/8,
 * ::1), an address a phone that scans a QR code cannot open.
 */
export function isLoopbackPortalUrl(value: string): boolean {
  const url = URL.parse(value);
  if (url == null) return false;
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}
