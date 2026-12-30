// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/**
 * The rules of a charging profile template that the API checks on save and again before a push
 * (`charging-profile-template-rules.ts`), which answers in English. The unit test reads that file,
 * so a rule without a text here fails it.
 */
const RULES = [
  [/^profilePurpose \S+ is not available in OCPP 1\.6$/, 'smartCharging.rules.purposeNotIn16'],
  [/^recurrencyKind is required when profileKind is Recurring$/, 'validation.required'],
  [/^startSchedule is required when profileKind is \S+$/, 'validation.required'],
  [/^duration must not be negative$/, 'validation.numberNegative'],
  [/^At least one schedule period is required$/, 'smartCharging.timeSlotRequired'],
  [/^At most \d+ schedule periods are allowed$/, 'validation.maxItems'],
  [/^The first schedule period must start at 0$/, 'smartCharging.firstSlotStart'],
  [
    /^schedulePeriods must be ordered by strictly increasing startPeriod$/,
    'smartCharging.sameSlotStart',
  ],
  [/^A limit below 0 is not available in OCPP 1\.6$/, 'smartCharging.limitNegative'],
  [/^validFrom must be strictly before validTo$/, 'validation.endAfterStart'],
] as const;

/** The refusal of a template in the user's language, null for any other text. */
export function templateRuleText(t: TFunction, message: string): string | null {
  const key = RULES.find(([pattern]) => pattern.test(message))?.[1];
  // The number of a rule stands in its English text; no rule names more than one.
  return key == null ? null : t(key, { max: /\d{2,}/.exec(message)?.[0] });
}
