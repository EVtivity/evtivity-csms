// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { resolvePortalUrl } from '@evtivity/database';
import { config } from './config.js';

/**
 * The driver portal address for the portal links the worker builds: Settings >
 * Company > Portal URL when set (https only in production, a loopback host
 * excepted), else PORTAL_URL. No trailing slash. Links that carry a token use
 * deploymentPortalUrl.
 */
export function portalUrl(): Promise<string> {
  // An unset NODE_ENV counts as production, as in the API config.
  const httpsOnly = (process.env['NODE_ENV'] ?? 'production') === 'production';
  return resolvePortalUrl(config.PORTAL_URL, { httpsOnly });
}

/**
 * The deployment portal address (PORTAL_URL, no trailing slash) for links that
 * carry a token, such as the guest session token of the payment terminal
 * receipt link (owner decision 2026-12-17). Never the Company Portal URL.
 */
export function deploymentPortalUrl(): Promise<string> {
  return Promise.resolve(config.PORTAL_URL.trim().replace(/\/+$/, ''));
}
