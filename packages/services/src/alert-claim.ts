// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** Longer than the emails of one alert take. */
const CLAIM = '10 minutes';

/**
 * Lets one worker at a time send the emails of `key`. `work` reads what is due, sends it and notes it
 * as sent, in this order: a worker that stops in between leaves it due, and the next one sends it after
 * the claim has ended. So an email may go out twice, and is never lost. Null while another one works.
 */
export async function underAlertClaim<T>(
  sql: postgres.Sql,
  key: string,
  work: () => Promise<T>,
): Promise<T | null> {
  const [claim] = await sql<{ until: string }[]>`
    INSERT INTO certificate_alert_claims AS c (key, until) VALUES (${key}, now() + ${CLAIM}::interval)
    ON CONFLICT (key) DO UPDATE SET until = EXCLUDED.until WHERE c.until <= now()
    RETURNING until::text
  `;
  if (claim == null) return null;
  // Not in a `finally`: after an error the claim ends by its time, so nothing is sent over and over.
  const result = await work();
  await sql`
    DELETE FROM certificate_alert_claims WHERE key = ${key} AND until::text = ${claim.until}
  `;
  return result;
}
