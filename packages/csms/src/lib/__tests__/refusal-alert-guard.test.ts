// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * A refusal that belongs to no field is announced: `SaveError` has the alert role, `FieldError`
 * has none (its control names it). "Tariff overlaps with an existing tariff" stood in a
 * `FieldError` below the form, so a screen reader said nothing.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The `FieldError` lines that show a failed request. */
function silentRefusals(source: string): string[] {
  return [...source.matchAll(/<FieldError\b[^>]*>([\s\S]*?)<\/FieldError>/g)]
    .map((match) => match[1] ?? '')
    .filter((text) =>
      /\b\w*(?:[mM]utation|save|act)\.error\b|(?<!Load)[fF]ailed'|'errors\.[A-Z]|conflictMessage/.test(
        text,
      ),
    );
}

describe('refusals below a form', () => {
  it('shows none of them in a line without the alert role', () => {
    const offenders = Object.entries(SOURCES).flatMap(([path, source]) =>
      silentRefusals(source).map((text) => `${path}: ${text.trim()}`),
    );
    expect(offenders).toEqual([]);
  });

  it('tells a refusal from the error of a field', () => {
    expect(silentRefusals('<FieldError>{errorText(saveMutation.error)}</FieldError>')).toHaveLength(
      1,
    );
    expect(silentRefusals("<FieldError>{t('payments.setupFailed')}</FieldError>")).toHaveLength(1);
    expect(silentRefusals('<FieldError id="a">{errors.name}</FieldError>')).toEqual([]);
  });
});
