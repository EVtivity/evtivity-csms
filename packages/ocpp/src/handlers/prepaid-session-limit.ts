// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { NO_CEILING_CENTS, client, raiseUnderLimits } from '@evtivity/database';

/**
 * The credit a prepaid session may spend: the cost ceiling the Started
 * projection reserved for it (`linkPrepaidToken`, the balance minus what the
 * token's other active and unsettled sessions reserve). The 2.1
 * TransactionEventResponse sends it as `transactionLimit.maxCost`
 * (C17.FR.03). Returns null when the session of this transaction at the
 * station is not linked to the token yet or has no ceiling.
 */
export async function prepaidSessionCeilingCents(
  stationId: string,
  transactionId: string,
  tokenId: string,
): Promise<number | null> {
  const [row] = await client`
    SELECT cs.cost_ceiling_cents
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    WHERE st.station_id = ${stationId}
      AND cs.transaction_id = ${transactionId}
      AND cs.token_id = ${tokenId}
    LIMIT 1
  `;
  const ceiling = row?.['cost_ceiling_cents'] as number | string | null | undefined;
  return ceiling != null ? Number(ceiling) : null;
}

/**
 * Records the cost ceiling the response sent the station as
 * `transactionLimit.maxCost` for a session billed on account or held to its
 * RFID card's limit, so a ceiling that changes later is sent once on the next
 * TransactionEventResponse (takeChangedCeiling, E16.FR.02).
 */
export async function markCeilingSent(
  stationId: string,
  transactionId: string,
  ceilingCents: number,
): Promise<void> {
  await client`
    UPDATE charging_sessions cs
    SET cost_ceiling_sent_cents = ${ceilingCents}
    FROM charging_stations st
    WHERE st.id = cs.station_id
      AND st.station_id = ${stationId}
      AND cs.transaction_id = ${transactionId}
      AND cs.billing_mode IS NOT NULL
  `;
}

/**
 * The cost ceiling of a running session that the station has not been sent
 * yet, claimed as sent in the same statement, so it goes out once (E16.FR.02:
 * the CSMS includes a limit it sets or changes once, in the first possible
 * TransactionEventResponse), NO_CEILING_CENTS for one taken off. Null when
 * nothing new is to be sent, or the session is stopping.
 *
 * A higher ceiling ends a pause at the old one at `at`, the time of the event.
 */
export async function takeChangedCeiling(
  stationId: string,
  transactionId: string,
  at: string,
): Promise<number | null> {
  const [row] = await client`
    UPDATE charging_sessions cs
    SET cost_ceiling_sent_cents = cs.cost_ceiling_cents,
        limit_pauses = CASE
          WHEN COALESCE(cs.cost_ceiling_cents, ${NO_CEILING_CENTS}) > old.sent
            AND jsonb_array_length(cs.limit_pauses) > 0
            AND cs.limit_pauses->-1->>'to' IS NULL
          THEN jsonb_set(cs.limit_pauses, '{-1,to}', to_jsonb(${at}::timestamptz))
          ELSE cs.limit_pauses END
    FROM (
      SELECT o.id, o.cost_ceiling_sent_cents AS sent
      FROM charging_sessions o
      JOIN charging_stations st ON st.id = o.station_id
      WHERE st.station_id = ${stationId} AND o.transaction_id = ${transactionId}
    ) old
    WHERE cs.id = old.id
      AND cs.billing_mode IS NOT NULL
      AND cs.status = 'active'
      AND cs.stopped_reason IS NULL
      AND cs.cost_ceiling_cents IS DISTINCT FROM old.sent
    RETURNING cs.cost_ceiling_cents
  `;
  if (row == null) return null;
  const ceiling = row['cost_ceiling_cents'] as number | string | null;
  return ceiling != null ? Number(ceiling) : NO_CEILING_CENTS;
}

/**
 * A 2.1 station suspended a session at the ceiling it was sent (TransactionEvent
 * Updated, triggerReason CostLimitReached, E16.FR.05). It resumes when the limit
 * is raised (E16 scenario 2, step 4a), so a session that goes on gets a new
 * ceiling now, and the same response sends it (takeChangedCeiling). `costCents`
 * is the cost at the report. False when its limit is used up, the driver set the
 * limit it stands at, or the session is not a running one that got a ceiling.
 * Errors propagate.
 */
export async function raiseCeilingAtCostLimit(
  stationId: string,
  transactionId: string,
  costCents: number | null,
): Promise<boolean> {
  const [row] = await client<Array<{ id: string }>>`
    SELECT cs.id
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    WHERE st.station_id = ${stationId}
      AND cs.transaction_id = ${transactionId}
      AND cs.billing_mode IS NOT NULL
      AND cs.status = 'active'
    LIMIT 1
  `;
  if (row == null) return false;
  return (await raiseUnderLimits(client, row.id, costCents))?.raised ?? false;
}

/**
 * The credit an account session may spend (plan S8): the cost ceiling the
 * payment gate gave it (`startUnderLimits`). The 2.1 TransactionEventResponse sends it as
 * `transactionLimit.maxCost`. Returns null when the session of this
 * transaction at the station is not billed on account or has no ceiling (its
 * fleet has no limit, or the gate has not reserved it yet).
 */
export async function accountSessionCeilingCents(
  stationId: string,
  transactionId: string,
): Promise<number | null> {
  const [row] = await client`
    SELECT cs.cost_ceiling_cents
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    WHERE st.station_id = ${stationId}
      AND cs.transaction_id = ${transactionId}
      AND cs.billing_mode = 'account'
    LIMIT 1
  `;
  const ceiling = row?.['cost_ceiling_cents'] as number | string | null | undefined;
  return ceiling != null ? Number(ceiling) : null;
}

/**
 * The cost ceiling of a session whose fleet RFID card has a monthly spending
 * limit (`startUnderLimits`). Null when the
 * session has no ceiling or its card no limit.
 */
export async function cardLimitedSessionCeilingCents(
  stationId: string,
  transactionId: string,
): Promise<number | null> {
  const [row] = await client`
    SELECT cs.cost_ceiling_cents
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    JOIN driver_tokens dt ON dt.id = cs.token_id
    WHERE st.station_id = ${stationId}
      AND cs.transaction_id = ${transactionId}
      AND dt.monthly_limit_cents IS NOT NULL
    LIMIT 1
  `;
  const ceiling = row?.['cost_ceiling_cents'] as number | string | null | undefined;
  return ceiling != null ? Number(ceiling) : null;
}
