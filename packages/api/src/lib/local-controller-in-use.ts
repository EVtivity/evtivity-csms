// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import { AppError } from '@evtivity/lib';

/**
 * Refuses (409 LOCAL_CONTROLLER_IN_USE) a controller that still has members or
 * a delegated panel. The controller delete and the station delete (security
 * review AZ-L2) both check it. Kept apart from the controller service, so the
 * station routes do not load the OCPP server code.
 */
export async function assertLocalControllerNotInUse(id: string): Promise<void> {
  const [inUse] = await client<{ members: number; panels: number }[]>`
    SELECT
      (SELECT count(*)::int FROM charging_stations WHERE local_controller_id = ${id}) AS members,
      (SELECT count(*)::int FROM panels WHERE local_controller_id = ${id}) AS panels
  `;
  if ((inUse?.members ?? 0) > 0 || (inUse?.panels ?? 0) > 0) {
    throw new AppError(
      'Remove the members and the delegated panel of this local controller first',
      409,
      'LOCAL_CONTROLLER_IN_USE',
    );
  }
}
