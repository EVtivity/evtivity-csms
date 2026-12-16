// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import Handlebars from 'handlebars';
import {
  STATION_MESSAGE_DEFAULTS,
  STATION_MESSAGE_LANGUAGES,
  STATION_PER_MINUTE_LABELS,
  STATION_PRICE_SUMMARY_LABELS,
  DEFAULT_STATION_MESSAGE_LANGUAGE,
  isStationMessageLanguage,
  STATION_SCREEN_WELCOME,
  stationScreenWelcome,
} from '../station-message-defaults.js';
import type { StationMessageState } from '../station-message.js';
import { finishStationMessage } from '../station-message.js';
import { compileAllowedTemplate } from '../template-safety.js';

const EXPECTED_STATES: StationMessageState[] = [
  'available',
  'occupied',
  'reserved',
  'charging',
  'suspended',
  'discharging',
  'faulted',
  'unavailable',
  'payment_failed',
  'payment_required',
  'guest_unauthorized',
  'unauthorized',
  'prepaid_exhausted',
  'account_credit_limit',
  'card_monthly_limit',
  'card_charge_scope',
  'usage_limit',
  'terminal_card',
  'terminal_result',
  'terminal_receipt',
];

describe('STATION_MESSAGE_LANGUAGES', () => {
  it('lists the five UI languages with English as the default', () => {
    expect([...STATION_MESSAGE_LANGUAGES]).toEqual(['en', 'de', 'es', 'zh', 'zh-TW']);
    expect(DEFAULT_STATION_MESSAGE_LANGUAGE).toBe('en');
  });

  it('accepts only supported language codes', () => {
    expect(isStationMessageLanguage('de')).toBe(true);
    expect(isStationMessageLanguage('zh-TW')).toBe(true);
    expect(isStationMessageLanguage('fr')).toBe(false);
    expect(isStationMessageLanguage('DE')).toBe(false);
    expect(isStationMessageLanguage(null)).toBe(false);
  });
});

describe('STATION_MESSAGE_DEFAULTS', () => {
  it('has a template set for every language', () => {
    expect(Object.keys(STATION_MESSAGE_DEFAULTS).sort()).toEqual(
      [...STATION_MESSAGE_LANGUAGES].sort(),
    );
  });

  for (const language of STATION_MESSAGE_LANGUAGES) {
    describe(language, () => {
      const defaults = STATION_MESSAGE_DEFAULTS[language];

      it('covers every StationMessageState with no extras', () => {
        expect(Object.keys(defaults).sort()).toEqual([...EXPECTED_STATES].sort());
      });

      it('provides a non-empty template that compiles for every state', () => {
        for (const state of EXPECTED_STATES) {
          const body = defaults[state];
          expect(body.trim().length).toBeGreaterThan(0);
          expect(() => Handlebars.compile(body, { noEscape: true })({})).not.toThrow();
        }
      });

      it('shows prices and the tax note on the available screen', () => {
        const body = defaults.available;
        expect(body).toContain('{{pricingDisplay}}');
        expect(body).toContain('{{#if taxRatePercent}}');
        expect(body).toContain('{{#if pricesIncludeTax}}');
        expect(body).toContain('{{taxRatePercent}}');
      });

      it('starts every state screen with the brand line', () => {
        const states = [
          'available',
          'occupied',
          'reserved',
          'charging',
          'suspended',
          'discharging',
          'faulted',
          'unavailable',
        ] as const;
        for (const state of states) {
          expect(defaults[state].startsWith('{{brandLine}}\n')).toBe(true);
          expect(defaults[state]).not.toContain('{{companyName}}');
        }
      });

      it('leaves the station ID out of every default, with no blank line in its place', () => {
        for (const state of EXPECTED_STATES) {
          expect(defaults[state]).not.toContain('{{stationOcppId}}');
          expect(defaults[state]).not.toContain('\n\n');
        }
        expect(defaults.available.startsWith('{{brandLine}}\n{{pricingDisplay}}\n')).toBe(true);
      });

      it('exposes live charging metrics in the charging template', () => {
        const body = defaults.charging;
        expect(body).toContain('{{energyKwh}}');
        expect(body).toContain('{{powerKw}}');
        expect(body).toContain('{{costFormatted}}');
        expect(body).toContain('{{elapsedFormatted}}');
      });

      it('guards optional values behind Handlebars conditionals', () => {
        expect(defaults.reserved).toContain('{{#if driverFirstName}}');
        expect(defaults.reserved).toContain('{{reservationExpiresAt}}');
        expect(defaults.suspended).toContain('{{#if idleFeeRate}}');
        expect(defaults.charging).toContain('{{#if powerKw}}');
        expect(defaults.faulted).toContain('{{supportPhone}}');
        expect(defaults.payment_failed).toContain('{{#if supportPhone}}');
      });

      it('balances every Handlebars conditional', () => {
        for (const state of EXPECTED_STATES) {
          const body = defaults[state];
          const opens = (body.match(/{{#if/g) ?? []).length;
          const closes = (body.match(/{{\/if}}/g) ?? []).length;
          expect(opens).toBe(closes);
        }
      });

      it('has price summary labels with a price placeholder', () => {
        for (const format of ['compact', 'standard'] as const) {
          const labels = STATION_PRICE_SUMMARY_LABELS[language][format];
          for (const pattern of [labels.energy, labels.time, labels.session, labels.idle]) {
            expect(pattern).toContain('{price}');
          }
          expect(labels.free.length).toBeGreaterThan(0);
        }
        expect(STATION_PER_MINUTE_LABELS[language]).toContain('{price}');
      });
    });
  }

  it('words the English tax note as incl. or excl. with the rate', () => {
    const render = Handlebars.compile(STATION_MESSAGE_DEFAULTS.en.available, { noEscape: true });
    const base = { brandLine: 'ACME', stationOcppId: 'CS-1', pricingDisplay: '$0.36/kWh' };
    expect(render({ ...base, taxRatePercent: '19', pricesIncludeTax: true })).toBe(
      'ACME\n$0.36/kWh\nincl. 19% tax\nPlug in to start',
    );
    expect(render({ ...base, taxRatePercent: '8.25', pricesIncludeTax: false })).toBe(
      'ACME\n$0.36/kWh\nexcl. 8.25% tax\nPlug in to start',
    );
    expect(render({ ...base, taxRatePercent: '', pricesIncludeTax: false })).toBe(
      'ACME\n$0.36/kWh\nPlug in to start',
    );
  });

  it('words the German tax note as inkl. or zzgl. MwSt.', () => {
    const render = Handlebars.compile(STATION_MESSAGE_DEFAULTS.de.available, { noEscape: true });
    const base = { brandLine: 'ACME', stationOcppId: 'CS-1', pricingDisplay: '0,357 €/kWh' };
    expect(render({ ...base, taxRatePercent: '19', pricesIncludeTax: true })).toContain(
      'inkl. 19 % MwSt.',
    );
    expect(render({ ...base, taxRatePercent: '19', pricesIncludeTax: false })).toContain(
      'zzgl. 19 % MwSt.',
    );
  });
});

describe('stationScreenWelcome', () => {
  it('has a welcome with the company name in every display language', () => {
    for (const language of STATION_MESSAGE_LANGUAGES) {
      expect(STATION_SCREEN_WELCOME[language]).toContain('{{company}}');
      expect(stationScreenWelcome(language, 'Acme')).toContain('Acme');
      expect(stationScreenWelcome(language, 'Acme')).not.toContain('{{');
    }
    expect(stationScreenWelcome('en', 'Acme')).toBe('Welcome to Acme');
    expect(stationScreenWelcome('de', 'Acme')).toBe('Willkommen bei Acme');
  });

  it('inserts a company name with replacement patterns as written', () => {
    expect(stationScreenWelcome('en', 'A$&B $1')).toBe('Welcome to A$&B $1');
  });
});

describe('default bodies keep related text on one line (owner decision 2026-12-15)', () => {
  const full = {
    companyName: 'EVtivity',
    brandLine: 'ACME',
    stationOcppId: 'CS-1',
    pricingDisplay: '$0.30/kWh',
    energyKwh: '12.4',
    powerKw: '22',
    costFormatted: '$3.42',
    elapsedFormatted: '12m',
    idleFeeRate: '$0.10/min',
    supportPhone: '+1-555-0100',
    driverFirstName: 'Alex',
    reservationExpiresAt: '3:45 PM',
    terminalAmount: '$50.00',
    receiptUrl: 'https://example.com/r/1',
  };
  const render = (body: string, ctx: Record<string, unknown>): string =>
    finishStationMessage(compileAllowedTemplate(body, { noEscape: true })(ctx));

  for (const language of STATION_MESSAGE_LANGUAGES) {
    describe(language, () => {
      const defaults = STATION_MESSAGE_DEFAULTS[language];

      it('renders the support phone on the support line, and that line alone without one', () => {
        const withPhone = render(defaults.faulted, full).split('\n');
        expect(withPhone).toHaveLength(3);
        expect(withPhone[2]).toMatch(/\S \+1-555-0100$/);
        const withoutPhone = render(defaults.faulted, { ...full, supportPhone: '' });
        expect(withoutPhone.split('\n')).toHaveLength(3);
        expect(withoutPhone).toBe(withPhone.join('\n').replace(' +1-555-0100', ''));
      });

      it('renders the reservation on one line, with or without the driver name', () => {
        expect(render(defaults.reserved, full).split('\n')).toHaveLength(2);
        expect(render(defaults.reserved, full)).toContain('Alex');
        const anonymous = render(defaults.reserved, { ...full, driverFirstName: '' });
        expect(anonymous.split('\n')).toHaveLength(2);
        expect(anonymous).toContain('3:45 PM');
        expect(anonymous).not.toContain('Alex');
      });

      it('keeps one sentence on one line in the Occupied and Unauthorized bodies', () => {
        expect(render(defaults.occupied, full).split('\n')).toHaveLength(2);
        expect(render(defaults.unauthorized, full).split('\n')).toHaveLength(1);
      });

      it('fits the OCPP 2.0.1 limit of 512 characters and leaves no blank line', () => {
        for (const state of EXPECTED_STATES) {
          for (const ctx of [full, { companyName: 'EVtivity', stationOcppId: 'CS-1' }]) {
            const text = render(defaults[state], ctx);
            expect(text.length).toBeLessThanOrEqual(512);
            expect(text).not.toMatch(/\n\s*\n|^\s*\n| \n| $/);
          }
        }
      });
    });
  }
});
