// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { INVOICE_LABELS, describeLineItem } from '../invoice-labels.js';
import {
  DEFAULT_INVOICE_DESCRIPTION,
  INVOICE_DESCRIPTION_PARTS,
  INVOICE_LINE_TEXT_VARIABLES,
  describeInvoiceLine,
  invoiceLineVariables,
} from '../invoice-line-description.js';
import type { InvoiceLineFormatters } from '../invoice-line-description.js';

const en = INVOICE_LABELS.en;

const fmt: InvoiceLineFormatters = {
  date: (iso) => `D(${iso.slice(0, 10)})`,
  time: (iso) => `T(${iso.slice(11, 16)})`,
  kwh: (wh) => `${(wh / 1000).toFixed(2)} kWh`,
  number: (value, digits) =>
    new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value),
};

const details = {
  siteName: 'Harbour Depot',
  stationName: 'DEPOT-01',
  unitName: 'Bay A',
  evseId: 2,
  connectorId: 1,
  tokenLabel: 'Card 100',
  driverName: 'Ana Ruiz',
  startedAt: '2026-05-03T08:15:00.000Z',
  endedAt: '2026-05-03T09:05:00.000Z',
  energyWh: 12_345,
  transactionId: 'TX-10000',
  tariffName: 'Standard AC',
};

const driverSession = {
  kind: 'session',
  sessionDate: '2026-05-03',
  energyWh: 12_345,
  session: details,
};
const fleetSession = { ...driverSession, stationName: 'Harbour Depot DEPOT-01' };
const fleetIdle = { kind: 'idleFee', idleMinutes: 25, stationName: 'Harbour Depot DEPOT-01' };
const component = { kind: 'energy', segment: 2, session: details };

describe('describeInvoiceLine', () => {
  it.each([
    ['a driver invoice session line', driverSession],
    ['a fleet invoice session line', fleetSession],
    ['a fleet idle fee line', fleetIdle],
    ['a component line', component],
    ['a line without metadata', null],
    ['a reservation fee line', { kind: 'reservationFee' }],
  ])('prints %s as version 1 did with the default parts', (_name, metadata) => {
    expect(describeInvoiceLine(en, 'Stored text', metadata, DEFAULT_INVOICE_DESCRIPTION, fmt)).toBe(
      describeLineItem(en, 'Stored text', metadata),
    );
  });

  it('prints the kWh and the minutes of a line in the number format of the template', () => {
    const comma: InvoiceLineFormatters = {
      ...fmt,
      number: (value, digits) => value.toFixed(digits).replace('.', ','),
    };
    const line = (metadata: unknown): string =>
      describeInvoiceLine(en, '', metadata, DEFAULT_INVOICE_DESCRIPTION, comma);
    expect(line({ kind: 'session', sessionDate: '2026-05-03', energyWh: 8_000 })).toBe(
      'Charging session May 3, 2026 (8,00 kWh)',
    );
    expect(line({ kind: 'idleFee', idleMinutes: 1_440 })).toBe('Idle fee, 1440 min');
  });

  it('defaults to the summary and the place, joined with a middle dot', () => {
    expect(DEFAULT_INVOICE_DESCRIPTION).toEqual({ parts: ['summary', 'place'], separator: ' · ' });
    expect(describeInvoiceLine(en, '', fleetSession, DEFAULT_INVOICE_DESCRIPTION, fmt)).toBe(
      'Charging session May 3, 2026 (12.35 kWh) · Harbour Depot DEPOT-01',
    );
  });

  it.each([
    ['date', 'D(2026-05-03)'],
    ['energy', '12.35 kWh'],
    ['site', 'Harbour Depot'],
    ['station', 'DEPOT-01'],
    ['unit', 'Bay A'],
    ['evse', '2'],
    ['connector', '1'],
    ['transactionId', 'TX-10000'],
    ['tariff', 'Standard AC'],
    ['driver', 'Ana Ruiz'],
    ['token', 'Card 100'],
  ] as const)('prints the %s part from the line facts', (part, text) => {
    expect(
      describeInvoiceLine(en, '', driverSession, { parts: [part], separator: ' · ' }, fmt),
    ).toBe(text);
  });

  it('joins the parts in order with the separator and skips empty ones', () => {
    const setup = {
      parts: ['transactionId', 'place', 'station', 'energy'] as const,
      separator: ' | ',
    };
    expect(
      describeInvoiceLine(en, '', driverSession, { ...setup, parts: [...setup.parts] }, fmt),
    ).toBe('TX-10000 | DEPOT-01 | 12.35 kWh');
  });

  it('prints the place only on session lines', () => {
    expect(describeInvoiceLine(en, '', fleetIdle, { parts: ['place'], separator: '' }, fmt)).toBe(
      '',
    );
  });

  it('reads the date and energy of a fleet line without session facts', () => {
    const line = { kind: 'session', sessionDate: '2026-05-04', energyWh: 2_000 };
    expect(
      describeInvoiceLine(en, '', line, { parts: ['date', 'energy'], separator: ', ' }, fmt),
    ).toBe('D(2026-05-04), 2.00 kWh');
  });

  it('lists every part once', () => {
    expect(new Set(INVOICE_DESCRIPTION_PARTS).size).toBe(INVOICE_DESCRIPTION_PARTS.length);
  });
});

describe('invoiceLineVariables', () => {
  it('fills every line variable from the session facts', () => {
    const vars = invoiceLineVariables(driverSession, fmt);
    expect(Object.keys(vars).sort()).toEqual([...INVOICE_LINE_TEXT_VARIABLES].sort());
    expect(vars).toMatchObject({
      transactionId: 'TX-10000',
      site: 'Harbour Depot',
      station: 'DEPOT-01',
      unit: 'Bay A',
      evse: '2',
      connector: '1',
      energyKwh: '12.35 kWh',
      tariff: 'Standard AC',
      driver: 'Ana Ruiz',
      token: 'Card 100',
      startDate: 'D(2026-05-03)',
      startTime: 'T(08:15)',
      endDate: 'D(2026-05-03)',
      endTime: 'T(09:05)',
    });
  });

  it('leaves every variable empty on a line without session facts', () => {
    const vars = invoiceLineVariables({ kind: 'reservationFee' }, fmt);
    expect(Object.values(vars).every((v) => v === '')).toBe(true);
  });
});
