// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply } from 'fastify';
import { ERROR_CODES } from './error-codes.generated.js';
import { errorWith } from './response-schemas.js';

/** The 504 of a route that waits for a station's answer (`sendCommandFailure`). */
export const stationTimeoutResponse = errorWith('Station did not respond within timeout', [
  ERROR_CODES.STATION_TIMEOUT,
]);

/** The 504 of a change of the password or the security profile (station-security.service.ts). */
export const stationChangeTimeoutResponse = errorWith(
  'The station did not respond in time. STATION_TIMEOUT: nothing changed. STATION_CHANGE_UNCONFIRMED: the old and the new settings are both accepted until the station signs in with the new ones',
  [ERROR_CODES.STATION_CHANGE_UNCONFIRMED, ERROR_CODES.STATION_TIMEOUT],
);

/**
 * Answers a request whose command the station did not carry out: 504 `STATION_TIMEOUT` when no
 * answer came in time, so a person reads that the station did not answer, else 502
 * `OCPP_COMMAND_FAILED` with the reason.
 */
export async function sendCommandFailure(
  reply: FastifyReply,
  result: { error?: string | undefined; timedOut?: boolean | undefined },
): Promise<void> {
  if (result.timedOut === true) {
    await reply.status(504).send({ error: 'Station did not respond', code: 'STATION_TIMEOUT' });
    return;
  }
  await reply
    .status(502)
    .send({ error: result.error ?? 'Command failed', code: 'OCPP_COMMAND_FAILED' });
}
