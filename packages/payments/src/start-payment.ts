// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  client,
  evseStartKinds,
  isStationChargingFree,
  loadStationEvseKinds,
  resolveAccountBilling,
} from '@evtivity/database';
import type { PaymentContext } from './context.js';
import { PaymentProviderNotConfiguredError } from './errors.js';
import { pinnedProvider, resolveActivePaymentState } from './pinning.js';
import { sessionMethod } from './session-payments.js';

/**
 * Whether a driver session that has to be paid can be. off: payments are off,
 * nobody pays. provider_unavailable: a provider is selected and this process
 * cannot use it, a fault of the operator's settings. no_payment_method: the
 * driver has no default method, or one saved with a provider that is gone.
 */
export type DriverPaymentState =
  | { kind: 'ready' | 'off' | 'no_payment_method' }
  | { kind: 'provider_unavailable'; providerId: string };

/** The one reading of `DriverPaymentState`, for the payment gate and the check before a start. */
export async function driverPaymentState(
  driverId: string,
  ctx: PaymentContext,
): Promise<DriverPaymentState> {
  const active = await resolveActivePaymentState(ctx);
  if (active.kind === 'off') return { kind: 'off' };
  if (active.kind === 'unavailable') {
    return { kind: 'provider_unavailable', providerId: active.providerId };
  }
  const method = await sessionMethod({ driverId, methodRowId: null });
  if (method == null) return { kind: 'no_payment_method' };
  try {
    await pinnedProvider(ctx.registry, method.provider);
    return { kind: 'ready' };
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) return { kind: 'no_payment_method' };
    throw err;
  }
}

/**
 * Why a start of this driver at the station would be stopped by the payment
 * gate, asked before the start (Authorize, an operator's remote start); null
 * when it would not. It reads what the gate reads (`driverPaymentState`), no
 * fleet that bills the driver on account, and a paid tariff on every EVSE (the
 * EVSE is not known yet, so one free EVSE keeps the start). The caller rules
 * out what the gate decides on its own: free vend, roaming, prepaid and fleet
 * RFID cards, guests.
 *
 * Null at a conformance test station, and while the driver charges at this
 * station (the portal placed the hold of that session, or the RFID card is
 * presented to end it), also when the CSMS gave the session up and the station
 * has not ended it (as `claimSessionStopRepeat` counts it).
 */
export async function startPaymentProblem(
  input: { stationOcppId: string; driverId: string },
  ctx: PaymentContext,
): Promise<'no_payment_method' | 'provider_unavailable' | null> {
  const payment = await driverPaymentState(input.driverId, ctx);
  if (payment.kind === 'ready' || payment.kind === 'off') return null;
  const [station] = await client<Array<{ id: string; is_conformance: boolean; charging: boolean }>>`
    SELECT st.id, st.is_conformance, EXISTS (
      SELECT 1 FROM charging_sessions cs
      WHERE cs.station_id = st.id AND cs.driver_id = ${input.driverId}
        AND (cs.status = 'active' OR (
          cs.status = 'faulted' AND cs.transaction_id IS NOT NULL
          -- The stop is repeated while the station reports the session.
          AND cs.stop_requested_at > now() - interval '1 hour'
          AND NOT EXISTS (
            SELECT 1 FROM transaction_events te
            WHERE te.session_id = cs.id AND te.event_type = 'ended'
          )
        ))
    ) AS charging
    FROM charging_stations st WHERE st.station_id = ${input.stationOcppId}
  `;
  if (station == null || station.is_conformance || station.charging) return null;
  if ((await resolveAccountBilling(client, input.driverId)) != null) return null;

  const evseKinds = new Set((await loadStationEvseKinds(client, station.id)).values());
  if (evseKinds.size === 0) evseKinds.add(null);
  for (const kind of evseKinds) {
    const free = await isStationChargingFree(
      {
        stationUuid: station.id,
        driverUuid: input.driverId,
        reserved: false,
        freeVend: false,
        chargingKinds: evseStartKinds(kind),
      },
      client,
    );
    if (free) return null;
  }
  return payment.kind;
}
