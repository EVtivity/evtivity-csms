// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { resolvePortalUrl } from '@evtivity/database';
import { config } from './config.js';

/**
 * The driver portal address for portal links the OCPP server builds: Settings >
 * Company > Portal URL when set (https only in production, a loopback host
 * excepted), else PORTAL_URL. No trailing slash.
 */
export function portalUrl(): Promise<string> {
  // An unset NODE_ENV counts as production, as in the API config.
  const httpsOnly = (process.env['NODE_ENV'] ?? 'production') === 'production';
  return resolvePortalUrl(config.PORTAL_URL, { httpsOnly });
}
