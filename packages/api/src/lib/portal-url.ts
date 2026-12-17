// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { resolvePortalUrl } from '@evtivity/database';
import { config } from './config.js';

/**
 * The driver portal address for portal links the API builds: Settings >
 * Company > Portal URL when set (https only in production, a loopback host
 * excepted), else PORTAL_URL. No trailing slash. Links that carry a one-time
 * token stay on PORTAL_URL (owner decision 2026-12-17).
 */
export function portalUrl(): Promise<string> {
  return resolvePortalUrl(config.PORTAL_URL, { httpsOnly: config.NODE_ENV === 'production' });
}

/**
 * The deployment portal address (PORTAL_URL, no trailing slash) for links that
 * carry a token: one-time tokens and the guest session token of the payment
 * terminal receipt link (owner decision 2026-12-17). Never the Company Portal
 * URL, so a settings change cannot send a token to another host.
 */
export function deploymentPortalUrl(): Promise<string> {
  return Promise.resolve(config.PORTAL_URL.trim().replace(/\/+$/, ''));
}

/**
 * The portal addresses a browser may run the portal from: the resolved one
 * first, then PORTAL_URL while the two differ.
 */
export async function portalUrls(): Promise<string[]> {
  const resolved = await portalUrl();
  const deployment = await deploymentPortalUrl();
  return resolved === deployment ? [resolved] : [resolved, deployment];
}

/**
 * The portal address a 3D Secure return URL is built from for a page served
 * at `origin`: the portal address with that origin, else the resolved one
 * (which then refuses the origin).
 */
export async function portalBrowserBase(origin: string): Promise<string> {
  const urls = await portalUrls();
  return urls.find((url) => URL.parse(url)?.origin === origin) ?? urls[0] ?? (await portalUrl());
}
