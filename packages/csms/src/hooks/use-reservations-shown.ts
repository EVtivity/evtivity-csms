// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useFeatureFlags } from '@/hooks/use-feature-flags';

/**
 * Under `['reservations']`, so every change of a reservation (an own one, and
 * `reservation.changed` of others) reads it again.
 */
export const OPEN_RESERVATIONS_KEY = ['reservations', 'open-exist'] as const;

/** The statuses of `OPEN_RESERVATION_STATUSES`; the list takes one at a time. */
const OPEN_STATUSES = ['scheduled', 'active'] as const;

async function openReservationsExist(): Promise<boolean> {
  for (const status of OPEN_STATUSES) {
    const { total } = await api.get<{ total: number }>(`/v1/reservations?status=${status}&limit=1`);
    if (total > 0) return true;
  }
  return false;
}

/**
 * Whether the Reservations menu entry and tabs show: reservations are on, or
 * the caller may see a planned or active one. The switch in Settings blocks new
 * reservations only, so an open one stays within reach.
 *
 * Asked only while the switch is off and with `reservations:read`, through the
 * reservations list, which applies the site scope of the caller. The public
 * feature flags say nothing about open reservations. False until the answer
 * arrives and on an error (the pages stay reachable by URL).
 */
export function useReservationsShown(): boolean {
  const canRead = useHasPermission('reservations:read');
  const { reservationEnabled } = useFeatureFlags().flags;
  const { data } = useQuery({
    queryKey: OPEN_RESERVATIONS_KEY,
    queryFn: openReservationsExist,
    enabled: canRead && !reservationEnabled,
    staleTime: 60_000,
  });
  return reservationEnabled || data === true;
}
