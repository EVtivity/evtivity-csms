// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import zh from '../../i18n/locales/zh.json';
import zhTW from '../../i18n/locales/zh-TW.json';
import { PricingDisplay, type OtherPrice, type PricingInfo } from '../PricingDisplay';

await i18next.use(initReactI18next).init({
  lng: 'en',
  interpolation: { escapeValue: false },
  resources: Object.fromEntries(
    Object.entries({ en, de, es, zh, 'zh-TW': zhTW }).map(([k, v]) => [k, { translation: v }]),
  ),
});
afterEach(cleanup);

const price = (over: Partial<OtherPrice>): OtherPrice => ({
  pricePerKwh: '0.68',
  pricePerMinute: '0.10',
  pricePerSession: '2.50',
  idleFeePricePerMinute: '0.50',
  taxRate: null,
  restrictions: null,
  chargingKind: null,
  ...over,
});
const pricing: PricingInfo = {
  ...price({ pricePerKwh: '0.50' }),
  currency: 'USD',
  timezone: 'America/Denver',
  nextPrices: [{ ...price({}), startsAt: '2026-12-25T00:00:00.000Z' }],
  otherPrices: [
    price({
      restrictions: {
        daysOfWeek: [1, 2, 3, 4, 5],
        timeRange: { startTime: '07:00', endTime: '10:00' },
      },
    }),
    price({ restrictions: { daysOfWeek: [0, 6] } }),
  ],
};
const text = (id: string): string =>
  screen.getByTestId(id).textContent.replace(/\u00a0|\u202f/g, ' ');

describe('the price periods in every language', () => {
  it.each([
    [
      'en',
      'From 5:00 PM$0.68/kWh, $0.10/min, start $2.50, idle $0.50/min',
      'Show all prices (2 more periods)',
      'Mon–Fri 7:00 AM–10:00 AM',
      'Times are local time in Denver',
    ],
    [
      'de',
      'Ab 17:000,68 $/kWh, 0,10 $/Min., Start 2,50 $, Standgebühr 0,50 $/Min.',
      'Alle Preise zeigen (2 weitere Zeiträume)',
      'Mo–Fr 07:00–10:00',
      'Zeiten sind Ortszeit in Denver',
    ],
    ['es', 'Desde las 17:00', 'Ver todos los precios (2 periodos más)', 'Lun–Vie', 'Denver'],
    ['zh', '17:00 起', '显示全部价格（另有 2 个时段）', '周一–周五', 'Denver'],
    ['zh-TW', '起', '顯示全部價格（另有 2 個時段）', '–', 'Denver'],
  ])('%s', async (language, next, button, days, zone) => {
    await i18next.changeLanguage(language);
    render(<PricingDisplay pricing={pricing} priceDisplay="net" />);
    expect(text('pricing-next')).toContain(next);
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(text('pricing-other-times')).toContain(days);
    expect(text('pricing')).toContain(zone);
    // No key left untranslated, no hour of the device's clock.
    expect(text('pricing')).not.toContain('charger.');
  });
});
