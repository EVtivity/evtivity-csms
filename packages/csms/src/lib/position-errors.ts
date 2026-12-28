// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { COORDINATE_LIMIT, parsePosition } from '@evtivity/lib/geo-position';

/** What is wrong with a typed position: the message for the field it is about, else nothing. */
export function positionErrors(
  t: TFunction,
  latitude: string,
  longitude: string,
): { latitude?: string; longitude?: string } {
  const position = parsePosition(latitude, longitude);
  if (position.ok) return {};
  const limit = COORDINATE_LIMIT[position.field];
  return {
    [position.field]:
      position.problem === 'missing'
        ? t('validation.required')
        : position.problem === 'invalid'
          ? t('validation.decimalDegrees')
          : t('validation.numberRange', { min: -limit, max: limit }),
  };
}
