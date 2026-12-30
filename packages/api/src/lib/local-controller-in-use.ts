// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { count, eq } from 'drizzle-orm';
import { chargingStations, db, panels } from '@evtivity/database';
import { AppError } from '@evtivity/lib';

/**
 * Refuses (409 LOCAL_CONTROLLER_IN_USE) a controller that still has members or
 * a delegated panel. The controller delete and the station delete (security
 * review AZ-L2) both check it. Kept apart from the controller service, so the
 * station routes do not load the OCPP server code. A delete checks it in its
 * transaction with the controller row locked, so no member joins meanwhile.
 */
export async function assertLocalControllerNotInUse(
  id: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<void> {
  const [members] = await executor
    .select({ total: count() })
    .from(chargingStations)
    .where(eq(chargingStations.localControllerId, id));
  const [delegated] = await executor
    .select({ total: count() })
    .from(panels)
    .where(eq(panels.localControllerId, id));
  if ((members?.total ?? 0) > 0 || (delegated?.total ?? 0) > 0) {
    throw new AppError(
      'Remove the members and the delegated panel of this local controller first',
      409,
      'LOCAL_CONTROLLER_IN_USE',
    );
  }
}
