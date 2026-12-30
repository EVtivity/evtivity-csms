// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ApiError } from '@/lib/api';

/**
 * Why a company-wide page no longer loads: the person lost the right (403) or the access to every
 * site (404) while the page was open. Null for every other error.
 */
export function accessEnded(error: unknown): 'permission' | 'allSites' | null {
  if (!(error instanceof ApiError)) return null;
  return error.status === 403 ? 'permission' : error.status === 404 ? 'allSites' : null;
}
