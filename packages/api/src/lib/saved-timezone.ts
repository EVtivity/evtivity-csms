// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { currentTimezone } from '@evtivity/lib/timezone-names';

/**
 * Gives the zone of a request its current name (`currentTimezone`), the one that is saved. False
 * for a zone Postgres does not know: the caller answers 400 VALIDATION_ERROR.
 */
export function takeCurrentTimezone(body: { timezone?: string | undefined }): boolean {
  if (body.timezone === undefined) return true;
  const current = currentTimezone(body.timezone);
  if (current == null) return false;
  body.timezone = current;
  return true;
}
