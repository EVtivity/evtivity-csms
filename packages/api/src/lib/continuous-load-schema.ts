// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import {
  CONTINUOUS_LOAD_PERCENT_RANGE,
  continuousLoad,
  type ContinuousLoad,
} from '@evtivity/load-rules/load-allocation';

/** What the Continuous Load (%) of a row means, and what null does. */
export const continuousLoadPercentText =
  'Continuous Load (%): the share of the breaker or fuse rating that may carry a continuous load such as EV charging, a whole number from 50 to 100. North America (NEC, CEC): 80, or 100 only for a breaker and panel listed for 100 percent continuous load. IEC countries (Europe, UK, Australia): 100 percent of the rated current, unless the installer sets a lower value for heat or grouped breakers. Null uses the default of the site country';

/** The Continuous Load (%) a panel, circuit or unit box write takes. */
export const continuousLoadPercentField = z
  .number()
  .int()
  .min(CONTINUOUS_LOAD_PERCENT_RANGE.min)
  .max(CONTINUOUS_LOAD_PERCENT_RANGE.max)
  .nullable()
  .optional()
  .describe(continuousLoadPercentText);

/** The stored Continuous Load (%) of a reply: null when the site country default applies. */
export const continuousLoadPercentItem = z
  .number()
  .int()
  .nullable()
  .describe('Continuous Load (%) set on the row; null uses the site country default');

/** The Continuous Load (%) in force on a reply. */
export const continuousLoadItem = z
  .object({
    percent: z.number().int().describe('Continuous Load (%) in force'),
    source: z
      .enum(['set', 'country'])
      .describe('set: the value set on the row; country: the default of the site country'),
  })
  .loose()
  .describe('The Continuous Load (%) the capacity is computed with');

/** The two Continuous Load (%) reply fields of a row. */
export function continuousLoadFields(
  percent: number | null | undefined,
  country: string | null,
): { continuousLoadPercent: number | null; continuousLoad: ContinuousLoad } {
  return {
    continuousLoadPercent: percent ?? null,
    continuousLoad: continuousLoad(percent, country),
  };
}
