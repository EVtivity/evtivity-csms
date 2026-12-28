// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { expect, it } from 'vitest';
import { positionErrors } from '../position-errors';

const t = ((key: string, o?: object) => `${key}${JSON.stringify(o ?? {})}`) as unknown as TFunction;

it('takes no position and a whole one', () => {
  expect(positionErrors(t, '', ' ')).toEqual({});
  expect(positionErrors(t, '50.11', '-8.68')).toEqual({});
});

it('names the field that is missing or out of range', () => {
  expect(positionErrors(t, '50.11', '')).toEqual({ longitude: 'validation.required{}' });
  expect(positionErrors(t, '95', '8')).toEqual({
    latitude: 'validation.numberRange{"min":-90,"max":90}',
  });
  // In range, but not as a coordinate is stored.
  expect(positionErrors(t, '1e1', '8')).toEqual({ latitude: 'validation.decimalDegrees{}' });
  expect(positionErrors(t, '50', '181')).toEqual({
    longitude: 'validation.numberRange{"min":-180,"max":180}',
  });
});
