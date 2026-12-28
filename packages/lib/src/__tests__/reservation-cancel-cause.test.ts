// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RESERVATION_CANCEL_CAUSES,
  RESERVATION_CANCEL_REASONS,
  reservationCancelCause,
} from '../reservation-cancel-cause.js';

const PACKAGES = resolve(import.meta.dirname, '../../..');

describe('reservationCancelCause', () => {
  it('knows every stored reason, and gives none for the own cancel', () => {
    expect(RESERVATION_CANCEL_REASONS.filter((r) => reservationCancelCause(r) == null)).toEqual([
      'driver_initiated',
      'expired_no_show',
    ]);
    expect(reservationCancelCause(null)).toBeNull();
  });

  it.each(
    ['csms', 'portal'].flatMap((app) => ['en', 'de', 'es', 'zh', 'zh-TW'].map((l) => [app, l])),
  )('has a text for each reason in the %s in %s', (app, language) => {
    const texts = JSON.parse(
      readFileSync(join(PACKAGES, `${app}/src/i18n/locales/${language}.json`), 'utf8'),
    ) as { reservations: { cancelReason: Record<string, string> } };
    expect(Object.keys(texts.reservations.cancelReason).sort()).toEqual(
      [...RESERVATION_CANCEL_REASONS].sort(),
    );
  });

  it.each(['en', 'de', 'es', 'zh', 'zh-TW'])('has a sentence for each cause in %s', (language) => {
    const texts = JSON.parse(
      readFileSync(join(PACKAGES, `portal/src/i18n/locales/${language}.json`), 'utf8'),
    ) as { reservations: { cancelledBecause: Record<string, string> } };
    expect(Object.keys(texts.reservations.cancelledBecause).sort()).toEqual(
      [...RESERVATION_CANCEL_CAUSES].sort(),
    );
  });
});
