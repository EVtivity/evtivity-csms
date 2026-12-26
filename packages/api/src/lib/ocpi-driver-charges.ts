// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';

/**
 * Whether partners can send, or sent, charges for our own drivers. A connected
 * partner approved as CPO or HUB gets the drivers' RFID cards (OCPI Tokens);
 * fleet cards and the internal token types go to partners as not valid or not
 * at all (`ocpi/services/emsp-tokens.ts`). A stored CDR without a charging
 * session of ours is one a partner sent.
 */
export async function readDriverCharges(): Promise<{
  cardsPublished: boolean;
  chargesReceived: boolean;
}> {
  const [row] = (await db.execute(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM ocpi_partners
        WHERE status = 'connected' AND (approved_roles ? 'CPO' OR approved_roles ? 'HUB')
      ) AND EXISTS (
        SELECT 1 FROM driver_tokens
        WHERE is_active AND fleet_id IS NULL
          AND token_type NOT IN ('NoAuthorization', 'Central')
      ) AS cards_published,
      EXISTS (SELECT 1 FROM ocpi_cdrs WHERE charging_session_id IS NULL) AS charges_received
  `)) as unknown as { cards_published: boolean; charges_received: boolean }[];
  return {
    cardsPublished: row?.cards_published === true,
    chargesReceived: row?.charges_received === true,
  };
}
