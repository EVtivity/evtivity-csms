// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RESERVATION_CANCEL_CAUSES, reservationCancelCause } from '../reservation-cancel-cause.js';

const PACKAGES = resolve(import.meta.dirname, '../../..');

describe('reservationCancelCause', () => {
  it('knows every stored reason, and gives none for the own cancel', () => {
    const schema = readFileSync(join(PACKAGES, 'database/src/schema/reservations.ts'), 'utf8');
    const values = /reservation_cancel_reason', \[([\s\S]*?)\]\)/.exec(schema)?.[1] ?? '';
    const reasons = [...values.matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
    expect(reasons.length).toBeGreaterThan(8);
    expect(reasons.filter((r) => reservationCancelCause(r) == null)).toEqual([
      'driver_initiated',
      'expired_no_show',
    ]);
    expect(reservationCancelCause(null)).toBeNull();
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
