// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import type { ServiceLogger } from '@evtivity/lib';
import { ALL_TEMPLATES_DIRS, dispatchDriverNotification } from './notification-dispatcher.js';

const NOTICE_EVERY_HOURS = 1;

/**
 * Tells a driver whose RFID card or vehicle was refused for a missing payment
 * method what to do, at most once an hour: only when no refusal was recorded
 * before this one in the last hour, so of several at the same moment the
 * first one tells. Fail-open.
 */
export async function sendMissingPaymentMethodNotice(
  deps: { sql: postgres.Sql; logger: ServiceLogger },
  driverId: string,
  refusal: { stationId: string; attemptId: number },
): Promise<void> {
  const { sql, logger } = deps;
  const { stationId, attemptId } = refusal;
  try {
    const [row] = await sql<Array<{ refused: number }>>`
      SELECT count(*)::int AS refused FROM authorize_attempts
      WHERE matched_driver_id = ${driverId} AND reason = 'no_payment_method'
        AND id < ${attemptId}
        AND created_at > now() - make_interval(hours => ${NOTICE_EVERY_HOURS})
    `;
    if (row?.refused !== 0) return;
    await dispatchDriverNotification(
      sql,
      'payment.MissingPaymentMethod',
      driverId,
      { stationId },
      ALL_TEMPLATES_DIRS,
    );
  } catch (err) {
    logger.warn({ err, driverId, stationId }, 'Missing payment method notice failed; continuing');
  }
}
