// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { OPERATOR_STATUS_LABELS, withStatusLabels } from '@evtivity/lib/charger-status';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTw from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';
import { paymentSortTexts } from '@/components/payments/payment-list-labels';
import { notificationSortTexts } from '@/components/notifications/shared';
import { valueOrderOf } from '@/hooks/use-list-sort';
import { accessLogActionTexts } from '../plain-names';
import { reservationStatusTexts } from '../reservation-status-label';
import { sessionSortTexts, stationSortTexts, textsAt } from '../sort-texts';

const LOCALES = { en, de, es, zh, 'zh-TW': zhTw };

function translate(locale: object): TFunction {
  return ((key: string, options: Record<string, unknown> = {}) => {
    const value = key
      .split('.')
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        locale,
      );
    if (value == null) return options['defaultValue'] ?? key;
    if (typeof value !== 'string') return value;
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name]));
  }) as unknown as TFunction;
}

const english = withStatusLabels(en, OPERATOR_STATUS_LABELS.en);
const t = translate(english);

/** The texts of these columns from the first to the last, as an ascending list shows them. */
function shownInOrder(texts: Record<string, string>): string[] {
  return valueOrderOf(texts, 'en')
    .split(',')
    .map((value) => texts[value] ?? '');
}

describe('the texts a list sorts by', () => {
  it('lists the actions of the log by the names it shows', () => {
    const shown = shownInOrder(accessLogActionTexts(t));
    const of = (name: string): number => shown.indexOf(name);
    expect(of('Passkey Added')).toBeGreaterThan(-1);
    expect(of('Passkey Added')).toBeLessThan(of('Signed In'));
    expect(of('Signed In')).toBeLessThan(of('Site: Changed'));
  });

  it('names a paused session by who paused it', () => {
    expect(sessionSortTexts(t).status).toMatchObject({
      active: en.status.active,
      idle: OPERATOR_STATUS_LABELS.en.idle,
      suspended_evse: OPERATOR_STATUS_LABELS.en.suspended_evse,
    });
  });

  it('names the statuses of stations and reservations, none by its key', () => {
    const texts = { ...stationSortTexts(t).status, ...reservationStatusTexts(t) };
    for (const [value, text] of Object.entries(texts)) expect(text, value).not.toBe(value);
  });

  it('names a payment status by its source, and an assigned credit card payment', () => {
    const { source, status } = paymentSortTexts(t);
    expect(status['ledger:allocated']).toBe('Assigned');
    expect(status['provider:captured']).toBe('Captured');
    expect(status['refund:succeeded']).toBe('Succeeded');
    expect(status['refund:captured']).toBeUndefined();
    expect(source['assigned']).toBe(en.finance.payments.assignedToInvoice);
  });

  it('reads only a group of texts from the locale file', () => {
    expect(textsAt(t, 'invoices.kinds')).toEqual(en.invoices.kinds);
    expect(textsAt(t, 'common.yes')).toEqual({});
  });

  it.each(Object.entries(LOCALES))('fits into the query of the API in %s', (language, locale) => {
    const translated = translate(locale);
    const longest = [accessLogActionTexts(translated), notificationSortTexts(translated).eventType];
    for (const texts of longest) {
      expect(Object.keys(texts).length).toBeGreaterThan(100);
      // `valueOrder` in the API takes 5000 characters, and a comma separates the values.
      expect(valueOrderOf(texts, language).length).toBeLessThan(5000);
      expect(Object.keys(texts).filter((value) => value.includes(','))).toEqual([]);
    }
  });
});
