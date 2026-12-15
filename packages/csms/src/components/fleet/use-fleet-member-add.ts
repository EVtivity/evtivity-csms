// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission, useIsFleetUser } from '@/lib/auth';

/** The fleet fields that decide who may change its members. */
export interface FleetMemberGateFields {
  accountBillingEnabled?: boolean;
  hasPricingGroup?: boolean;
}

/**
 * Whether an operator may change the members of the fleet: a site-restricted
 * user only of a fleet with no pricing group and no account billing (the API
 * answers 404 otherwise). Fleet users never add members directly.
 */
export function fleetMembersManageable(
  fleet: FleetMemberGateFields,
  viewer: { isFleetUser: boolean; hasAllSiteAccess: boolean },
): boolean {
  return (
    !viewer.isFleetUser &&
    (viewer.hasAllSiteAccess ||
      (fleet.accountBillingEnabled !== true && fleet.hasPricingGroup !== true))
  );
}

/**
 * Whether the viewer may add a member directly (`POST /v1/fleets/:id/drivers`):
 * the member gate, fleets:write and, for a fleet that bills on account,
 * payments:write, as the API.
 */
export function useCanAddFleetMemberDirectly(
  canManageMembers: boolean,
  accountBillingEnabled: boolean,
): boolean {
  const canWriteFleets = useHasPermission('fleets:write');
  const canWritePayments = useHasPermission('payments:write');
  return canManageMembers && canWriteFleets && (!accountBillingEnabled || canWritePayments);
}

/**
 * The add-member check for a page reached by URL: reads the fleet (same query
 * as the fleet page) and answers whether the viewer may add a member to it.
 */
export function useFleetMemberAddAccess(fleetId: string | undefined): {
  isLoading: boolean;
  canAdd: boolean;
} {
  const isFleetUser = useIsFleetUser();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const { data: fleet, isLoading } = useQuery({
    queryKey: ['fleets', fleetId],
    queryFn: () => api.get<FleetMemberGateFields>(`/v1/fleets/${fleetId ?? ''}`),
    enabled: fleetId != null,
  });
  const canManage =
    fleet != null && fleetMembersManageable(fleet, { isFleetUser, hasAllSiteAccess });
  const canAdd = useCanAddFleetMemberDirectly(canManage, fleet?.accountBillingEnabled === true);
  return { isLoading, canAdd };
}
