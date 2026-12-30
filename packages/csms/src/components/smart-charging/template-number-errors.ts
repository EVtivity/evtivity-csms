// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { OCPP_INTEGER_MAX, TEMPLATE_PROFILE_ID_MAX } from '@evtivity/lib/template-limits';

interface TemplateNumbers {
  profileId: string;
  stackLevel: number;
  evseId: number;
  duration: string;
}

/**
 * The errors of the whole number fields of a charging profile template, the same limits as
 * the API (`createTemplateBody` in `routes/smart-charging.ts`).
 */
export function templateNumberErrors(
  { profileId, stackLevel, evseId, duration }: TemplateNumbers,
  t: TFunction,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const check = (field: keyof TemplateNumbers, value: number, min: number, max: number): void => {
    if (!Number.isInteger(value) || value < min || value > max) {
      errors[field] = t('validation.wholeNumberRange', { min, max });
    }
  };
  if (profileId === '') errors.profileId = t('validation.required');
  else check('profileId', Number(profileId), 1, TEMPLATE_PROFILE_ID_MAX);
  check('stackLevel', stackLevel, 0, OCPP_INTEGER_MAX);
  check('evseId', evseId, 0, OCPP_INTEGER_MAX);
  if (duration !== '') check('duration', Number(duration), 1, OCPP_INTEGER_MAX);
  return errors;
}
