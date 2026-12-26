// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';

/** What a session's cost is made of (`sessionCostLines`), on the driver and guest session. */
export const costLinesField = z
  .array(
    z
      .object({
        part: z
          .enum(['energy', 'time', 'session', 'idle', 'reservation'])
          .describe(
            'energy, time: by kWh and minute. session: the flat fee. idle: the fee after charging ended. reservation: the fee per minute of the reservation the session was started from',
          ),
        grossCents: z.number().int().min(1).describe('Billed amount with its tax, in cents'),
      })
      .loose(),
  )
  .nullable()
  .optional()
  .describe(
    'The billed parts of the cost, tax included; they add up to it. Null when only the total is known',
  );
