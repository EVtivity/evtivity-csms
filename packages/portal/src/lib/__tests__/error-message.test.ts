// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll } from 'vitest';
import i18next, { type TFunction } from 'i18next';
import { DISPLAY_LABEL_PATTERN } from '@evtivity/lib/display-label';
import { ApiError } from '../api';
import { getErrorMessage, rateLimitedMessage } from '../error-message';

let t: TFunction;

beforeAll(async () => {
  const instance = i18next.createInstance();
  await instance.init({
    lng: 'en',
    resources: {
      en: {
        translation: {
          errors: {
            RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
            unknown: 'Something went wrong',
            RESERVATION_CONFLICT: 'This time slot is already reserved',
            OVERSUBSCRIPTION_EXCEEDED:
              'Total connected capacity ({{connectedKw}} kW) exceeds panel effective capacity ({{allowedKw}} kW)',
          },
          paymentProviders: {
            refused: {
              insufficient_funds: 'Insufficient funds.',
              card_declined: 'Your card was declined.',
              default: 'The card was refused.',
            },
          },
          validation: { invisibleCharacters: 'Contains invisible characters.' },
          favorites: { removeFailed: 'Could not remove favorite' },
        },
      },
    },
  });
  t = instance.t;
});

describe('getErrorMessage', () => {
  it('fills the translated message with the values of the reply details', () => {
    const err = new ApiError(400, {
      error: 'Total connected capacity (45.0 kW) exceeds panel effective capacity (19.2 kW)',
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 45, allowedKw: 19.2, count: 3, nested: { a: 1 } },
    });
    expect(getErrorMessage(err, t)).toBe(
      'Total connected capacity (45 kW) exceeds panel effective capacity (19.2 kW)',
    );
  });

  it('names invisible characters in a label instead of the pattern of the schema', () => {
    const err = new ApiError(400, {
      error: 'body/label must match pattern',
      code: 'VALIDATION_ERROR',
      details: { label: `must match pattern "${DISPLAY_LABEL_PATTERN.source}"` },
    });
    expect(getErrorMessage(err, t)).toBe('Contains invisible characters.');
  });

  it.each([
    ['insufficient_funds', 'Insufficient funds.'],
    ['card_declined', 'Your card was declined.'],
    ['generic_decline', 'Your card was declined.'],
    ['do_not_honor', 'The card was refused.'],
  ])('says why a card was declined (%s)', (reason, text) => {
    const err = new ApiError(400, {
      error: 'Your card has insufficient funds.',
      code: 'PAYMENT_FAILED',
      details: { reason, holdReleased: true },
    });
    expect(getErrorMessage(err, t)).toBe(text);
  });

  it('returns the translation for a known error code', () => {
    const err = new ApiError(409, { error: 'Conflict', code: 'RESERVATION_CONFLICT' });
    expect(getErrorMessage(err, t)).toBe('This time slot is already reserved');
  });

  it('prefers the code translation over the English body error', () => {
    const err = new ApiError(409, { error: 'English text', code: 'RESERVATION_CONFLICT' });
    expect(getErrorMessage(err, t, 'favorites.removeFailed')).toBe(
      'This time slot is already reserved',
    );
  });

  it('falls back to body.error when the code has no translation', () => {
    const err = new ApiError(400, { error: 'Server said no', code: 'NOT_A_REAL_CODE' });
    expect(getErrorMessage(err, t)).toBe('Server said no');
  });

  it('falls back to body.error when there is no code', () => {
    const err = new ApiError(400, { error: 'Server said no' });
    expect(getErrorMessage(err, t)).toBe('Server said no');
  });

  it('ignores an empty code', () => {
    const err = new ApiError(400, { error: 'Server said no', code: '' });
    expect(getErrorMessage(err, t)).toBe('Server said no');
  });

  it('returns the fallback key when the body is null', () => {
    expect(getErrorMessage(new ApiError(500, null), t, 'favorites.removeFailed')).toBe(
      'Could not remove favorite',
    );
  });

  it('returns the fallback key when the body is not an object', () => {
    expect(getErrorMessage(new ApiError(502, 'Bad Gateway'), t)).toBe('Something went wrong');
  });

  it('returns the fallback key for non-ApiError errors instead of their message', () => {
    expect(getErrorMessage(new TypeError('Failed to fetch'), t)).toBe('Something went wrong');
  });

  it('defaults the fallback to errors.unknown', () => {
    expect(getErrorMessage(undefined, t)).toBe('Something went wrong');
  });
});

describe('rateLimitedMessage', () => {
  it('returns the RATE_LIMITED translation for a 429', () => {
    const err = new ApiError(429, {
      error: 'Rate limit exceeded, retry in 11 seconds',
      code: 'RATE_LIMITED',
    });
    expect(rateLimitedMessage(err, t)).toBe('Too many requests. Wait a moment and try again.');
  });

  it('returns the translation for a 429 without a body', () => {
    expect(rateLimitedMessage(new ApiError(429, null), t)).toBe(
      'Too many requests. Wait a moment and try again.',
    );
  });

  it('returns null for other errors', () => {
    expect(rateLimitedMessage(new ApiError(401, { code: 'INVALID_CREDENTIALS' }), t)).toBeNull();
    expect(rateLimitedMessage(new Error('boom'), t)).toBeNull();
    expect(rateLimitedMessage(undefined, t)).toBeNull();
  });
});

describe('getErrorMessage number details', () => {
  const de =
    'Die angeschlossene Gesamtleistung ({{connectedKw}} kW) übersteigt die effektive Kapazität des Verteilers ({{allowedKw}} kW)';
  const en =
    'Total connected capacity ({{connectedKw}} kW) exceeds panel effective capacity ({{allowedKw}} kW)';
  const reply = () =>
    new ApiError(400, {
      error: 'Total connected capacity (4590.0 kW) exceeds panel effective capacity (19.2 kW)',
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 4590, allowedKw: 19.2 },
    });

  beforeAll(async () => {
    await i18next.init({
      lng: 'en',
      resources: {
        en: { translation: { errors: { OVERSUBSCRIPTION_EXCEEDED: en } } },
        de: { translation: { errors: { OVERSUBSCRIPTION_EXCEEDED: de } } },
      },
    });
  });

  it('formats numbers in German', async () => {
    await i18next.changeLanguage('de');
    expect(getErrorMessage(reply(), i18next.t)).toBe(
      'Die angeschlossene Gesamtleistung (4.590 kW) übersteigt die effektive Kapazität des Verteilers (19,2 kW)',
    );
  });

  it('formats numbers in English', async () => {
    await i18next.changeLanguage('en');
    expect(getErrorMessage(reply(), i18next.t)).toBe(
      'Total connected capacity (4,590 kW) exceeds panel effective capacity (19.2 kW)',
    );
  });
});
