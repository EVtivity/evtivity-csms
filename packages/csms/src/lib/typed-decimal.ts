// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { focusFirstInvalid } from '@evtivity/lib/focus-invalid';
import { getDecimalSeparator } from '@/lib/formatting';

/**
 * What a number field reports while its text is not a clear number. No caller can take it
 * for an amount: `Number` gives NaN, `parseMajorInputToCents` null, and `lib/api.ts` sends
 * no request that holds it.
 */
export const UNREADABLE_NUMBER = 'not a number';

type Form = Element | null;

const refusedListeners = new Set<(form: Form) => void>();

/** The form or dialog an element belongs to; null on a page that saves without one. */
export function formOf(element: Element | null): Form {
  return element?.closest('form, [role="dialog"]') ?? null;
}

/** Calls the listener with the form whose save was refused: a number field holds no clear number. */
export function onNumberRefused(listener: (form: Form) => void): () => void {
  refusedListeners.add(listener);
  return () => {
    refusedListeners.delete(listener);
  };
}

/**
 * The wrong number fields of the form that is saved say what is wrong, and the focus goes to the
 * first one. Another form on the page is left alone.
 */
export function numberRefused(): void {
  const form = formOf(document.activeElement);
  for (const listener of [...refusedListeners]) listener(form);
  focusFirstInvalid(form ?? document.body, (field) => formOf(field) === form);
}

export type TypedDecimalProblem = 'unclear' | 'negative' | 'decimals';

export type TypedDecimal =
  | { value: string; problem?: undefined }
  | { value?: undefined; problem: TypedDecimalProblem };

export interface TypedDecimalOptions {
  /** The UI language: it decides a text that can be read in two ways ("1.234"). */
  language: string;
  allowNegative?: boolean | undefined;
  /** The most fraction digits; more are refused, never cut. */
  decimalScale?: number | undefined;
  /** False for numbers nobody writes in groups of three (coordinates). */
  grouping?: boolean | undefined;
}

/** Spaces and apostrophes only ever group thousands. */
const SPACE = /[\s\u00a0\u202f'’]/;
const SPACE_GROUPS = /^[1-9]\d{0,2}(?:[\s\u00a0\u202f'’]\d{3})+$/;
const GROUPED = /^[1-9]\d{0,2}(?:[.,]\d{3})+$/;

function canonical(sign: string, whole: string, fraction: string): string {
  const digits = whole.replace(/^0+(?=\d)/, '');
  return `${sign}${digits === '' ? '0' : digits}${fraction === '' ? '' : `.${fraction}`}`;
}

/**
 * Reads a number the way people write it: "1234.5", "1,234.50", "1.234,50", "1 234,50".
 * Two kinds of separator are clear by themselves (the last one is the decimal separator).
 * One separator is read in the UI language when it could group thousands ("1.234"), else
 * it is the decimal separator ("12,5" also in English). Everything else is a problem to
 * show, never a guess: broken groups, letters, a minus sign or more decimals than allowed.
 */
export function readTypedDecimal(text: string, options: TypedDecimalOptions): TypedDecimal {
  const trimmed = text.trim();
  if (trimmed === '') return { value: '' };
  const sign = /^[-−]/.test(trimmed) ? '-' : '';
  let body = sign === '' ? trimmed : trimmed.slice(1).trim();
  const grouping = options.grouping !== false;

  if (SPACE.test(body)) {
    // "1 234,50": complete groups of three before the decimal separator, never "12 34".
    const whole = body.replace(/[.,]\d*$/, '');
    if (!grouping || !SPACE_GROUPS.test(whole)) return { problem: 'unclear' };
    body = whole.replace(/\D/g, '') + body.slice(whole.length);
    if (/[.,].*[.,]/.test(body)) return { problem: 'unclear' };
    const [units = '', cents = ''] = body.split(/[.,]/);
    return finish(sign, units, cents, options);
  }
  if (!/^[\d.,]+$/.test(body) || !/\d/.test(body)) return { problem: 'unclear' };

  const separators = body.replace(/\d/g, '');
  const last = separators.slice(-1);
  let whole = body;
  let fraction = '';
  if (separators.length > 0) {
    const at = body.lastIndexOf(last);
    const grouped = grouping && GROUPED.test(body) && new Set(separators).size === 1;
    const groupsThousands =
      grouped && (separators.length > 1 || last !== getDecimalSeparator(options.language));
    if (groupsThousands) {
      whole = body.replace(/[.,]/g, '');
    } else {
      whole = body.slice(0, at);
      fraction = body.slice(at + 1);
      if (separators.length > 1) {
        const onlyGroups =
          grouping &&
          !separators.slice(0, -1).includes(last) &&
          new Set(separators.slice(0, -1)).size === 1 &&
          GROUPED.test(whole);
        if (!onlyGroups) return { problem: 'unclear' };
        whole = whole.replace(/[.,]/g, '');
      }
    }
  }
  return finish(sign, whole, fraction, options);
}

function finish(
  sign: string,
  whole: string,
  fraction: string,
  { allowNegative, decimalScale }: TypedDecimalOptions,
): TypedDecimal {
  if (sign !== '' && allowNegative !== true) return { problem: 'negative' };
  if (decimalScale != null && fraction.length > decimalScale) return { problem: 'decimals' };
  return { value: canonical(sign, whole, fraction) };
}
