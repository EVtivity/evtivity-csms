// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PG_FOREIGN_KEY_VIOLATION, pgConstraintName, pgErrorCode } from '@evtivity/database';

/** The foreign key from fleet_reservations to fleets (no ON DELETE action). */
export const FLEET_RESERVATIONS_FLEET_FK = 'fleet_reservations_fleet_id_fleets_id_fk';

/** The foreign keys to `fleets` of the rows the fleet routes insert. */
const FLEET_FKS: readonly (string | null | undefined)[] = [
  'fleet_drivers_fleet_id_fleets_id_fk',
  'fleet_stations_fleet_id_fleets_id_fk',
  'pricing_group_fleets_fleet_id_fleets_id_fk',
  FLEET_RESERVATIONS_FLEET_FK,
];

/** Whether an insert failed because the fleet it names was deleted after the route read it. */
export function fleetIsGone(err: unknown): boolean {
  return pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION && FLEET_FKS.includes(pgConstraintName(err));
}
