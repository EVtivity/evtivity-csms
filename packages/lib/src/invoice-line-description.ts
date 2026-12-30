// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describeLineSummary, lineItemPlace } from './invoice-labels.js';
import type { InvoiceLabels } from './invoice-labels.js';

/**
 * The Description cell of an invoice line from the parts a template chooses,
 * and the line variables of the custom text column. Every value comes from
 * the line's metadata, copied at issue, never from live data.
 * Browser-safe (`@evtivity/lib/invoice-line-description`).
 */

export const INVOICE_DESCRIPTION_PARTS = [
  'summary',
  'place',
  'date',
  'energy',
  'site',
  'station',
  'unit',
  'evse',
  'connector',
  'transactionId',
  'tariff',
  'driver',
  'token',
] as const;
export type InvoiceDescriptionPart = (typeof INVOICE_DESCRIPTION_PARTS)[number];
export const INVOICE_DESCRIPTION_SEPARATOR_MAX_LENGTH = 10;

export interface InvoiceDescriptionSetup {
  parts: InvoiceDescriptionPart[];
  separator: string;
}

/** Version 1: what the line bills, then the place of a fleet session line. */
export const DEFAULT_INVOICE_DESCRIPTION: Readonly<InvoiceDescriptionSetup> = {
  parts: ['summary', 'place'],
  separator: ' · ',
};

/** The variables the custom text column may use. */
export const INVOICE_LINE_TEXT_VARIABLES = [
  'transactionId',
  'site',
  'station',
  'unit',
  'evse',
  'connector',
  'energyKwh',
  'tariff',
  'driver',
  'token',
  'startDate',
  'startTime',
  'endDate',
  'endTime',
] as const;
export type InvoiceLineTextVariable = (typeof INVOICE_LINE_TEXT_VARIABLES)[number];

/** The session facts copied onto a line at issue. */
export interface InvoiceLineSession {
  siteName?: string | null;
  stationName?: string | null;
  unitName?: string | null;
  evseId?: number | null;
  connectorId?: number | null;
  tokenLabel?: string | null;
  driverName?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  durationSeconds?: number | null;
  energyWh?: number | null;
  pricePerKwh?: string | null;
  transactionId?: string | null;
  tariffName?: string | null;
  components?: Partial<Record<'energy' | 'time' | 'sessionFee' | 'idleFee', number>>;
}

/** How the renderer prints dates, times and numbers in the invoice language and number format. */
export interface InvoiceLineFormatters {
  date: (iso: string) => string;
  time: (iso: string) => string;
  kwh: (wh: number) => string;
  /** A plain number in the number format of the template. */
  number: (value: number, fractionDigits: number) => string;
}

function metaOf(metadata: unknown): Record<string, unknown> {
  return metadata != null && typeof metadata === 'object'
    ? (metadata as Record<string, unknown>)
    : {};
}

/** The session facts of a line, empty when it has none. */
export function invoiceLineSession(metadata: unknown): InvoiceLineSession {
  const session = metaOf(metadata)['session'];
  return session != null && typeof session === 'object' ? session : {};
}

function text(value: string | number | null | undefined): string {
  return value == null ? '' : String(value);
}

function lineDate(metadata: unknown, fmt: InvoiceLineFormatters): string {
  const session = invoiceLineSession(metadata);
  if (session.startedAt != null) return fmt.date(session.startedAt);
  const sessionDate = metaOf(metadata)['sessionDate'];
  return typeof sessionDate === 'string' && sessionDate !== '' ? fmt.date(sessionDate) : '';
}

function lineEnergy(metadata: unknown, fmt: InvoiceLineFormatters): string {
  const session = invoiceLineSession(metadata);
  const wh = session.energyWh ?? metaOf(metadata)['energyWh'];
  return typeof wh === 'number' ? fmt.kwh(wh) : '';
}

function partText(
  part: InvoiceDescriptionPart,
  labels: InvoiceLabels,
  description: string,
  metadata: unknown,
  fmt: InvoiceLineFormatters,
): string {
  const session = invoiceLineSession(metadata);
  switch (part) {
    case 'summary':
      return describeLineSummary(labels, description, metadata, fmt.number);
    case 'place':
      return lineItemPlace(metadata);
    case 'date':
      return lineDate(metadata, fmt);
    case 'energy':
      return lineEnergy(metadata, fmt);
    case 'site':
      return text(session.siteName);
    case 'station':
      return text(session.stationName);
    case 'unit':
      return text(session.unitName);
    case 'evse':
      return text(session.evseId);
    case 'connector':
      return text(session.connectorId);
    case 'transactionId':
      return text(session.transactionId);
    case 'tariff':
      return text(session.tariffName);
    case 'driver': {
      const name = session.driverName ?? metaOf(metadata)['driverName'];
      return typeof name === 'string' ? name : '';
    }
    case 'token':
      return text(session.tokenLabel);
  }
}

/** The Description cell: the chosen parts in order, empty ones left out. */
export function describeInvoiceLine(
  labels: InvoiceLabels,
  description: string,
  metadata: unknown,
  setup: InvoiceDescriptionSetup,
  fmt: InvoiceLineFormatters,
): string {
  return setup.parts
    .map((part) => partText(part, labels, description, metadata, fmt))
    .filter((value) => value !== '')
    .join(setup.separator);
}

/** The values of the custom text column's variables for one line. */
export function invoiceLineVariables(
  metadata: unknown,
  fmt: InvoiceLineFormatters,
): Record<InvoiceLineTextVariable, string> {
  const session = invoiceLineSession(metadata);
  return {
    transactionId: text(session.transactionId),
    site: text(session.siteName),
    station: text(session.stationName),
    unit: text(session.unitName),
    evse: text(session.evseId),
    connector: text(session.connectorId),
    energyKwh: session.energyWh != null ? fmt.kwh(session.energyWh) : '',
    tariff: text(session.tariffName),
    driver: text(session.driverName),
    token: text(session.tokenLabel),
    startDate: session.startedAt != null ? fmt.date(session.startedAt) : '',
    startTime: session.startedAt != null ? fmt.time(session.startedAt) : '',
    endDate: session.endedAt != null ? fmt.date(session.endedAt) : '',
    endTime: session.endedAt != null ? fmt.time(session.endedAt) : '',
  };
}
