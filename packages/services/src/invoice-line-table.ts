// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isCustomInvoiceColumn } from '@evtivity/lib/invoice-template-document';
import type { InvoiceColumnMeasure } from '@evtivity/lib/invoice-table-layout';
import type {
  InvoiceTableColumn,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceDetail } from './invoice.service.js';
import type { InvoiceLabels, InvoiceLanguage } from './invoice-labels.js';
import type { InvoicePdfFonts } from './invoice-fonts.js';
import { invoiceCellStyles, measureColumns, uniformTableRow } from './invoice-table-rows.js';
import type { InvoiceTableRow } from './invoice-table-rows.js';

type LineItem = InvoiceDetail['lineItems'][number];

/** A driver's lines on a fleet invoice. */
export interface DriverLineGroup {
  driverId: string | null;
  driverName: string;
  /** The sessions of the fleet's RFID cards no member held. */
  fleetCards: boolean;
  items: LineItem[];
  /** Sum of the lines' net amounts. */
  netCents: number;
}

/**
 * The lines of a fleet invoice grouped by the driver in their metadata, in
 * the order the invoice lists them (the invoice is issued grouped by driver).
 */
export function groupLinesByDriver(lineItems: LineItem[]): DriverLineGroup[] {
  const groups: DriverLineGroup[] = [];
  const byKey = new Map<string, DriverLineGroup>();
  for (const item of lineItems) {
    const meta =
      item.metadata != null && typeof item.metadata === 'object'
        ? (item.metadata as Record<string, unknown>)
        : {};
    const driverId = typeof meta['driverId'] === 'string' ? meta['driverId'] : null;
    const driverName = typeof meta['driverName'] === 'string' ? meta['driverName'] : '';
    const fleetCards = driverId == null && meta['fleetCard'] === true;
    const key = driverId ?? (fleetCards ? 'fleet-cards' : '');
    let group = byKey.get(key);
    if (group == null) {
      group = { driverId, driverName, fleetCards, items: [], netCents: 0 };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
    group.netCents += item.totalCents;
  }
  return groups;
}

/** A line of the table and its discount sub-row, if any. */
export interface PreparedTableLine {
  row: InvoiceTableRow;
  discount: InvoiceTableRow | null;
}

/** A driver of a fleet invoice: the name above the lines and the subtotal row below. */
export interface PreparedDriverGroup {
  group: DriverLineGroup;
  name: string;
  subtotal: InvoiceTableRow;
}

/** Every row the line table prints, and each column's measured widths over all of them. */
export interface PreparedLineTable {
  header: InvoiceTableRow;
  lines: Map<LineItem, PreparedTableLine>;
  /** The driver groups of a fleet invoice, else null. */
  groups: PreparedDriverGroup[] | null;
  measures: InvoiceColumnMeasure[];
}

export interface LineTableContext {
  doc: PDFKit.PDFDocument;
  /** The fonts for a text: the document fonts, or a fallback that draws every character. */
  textFonts: (text: string) => InvoicePdfFonts;
  document: Pick<InvoiceTemplateDocument, 'columns'>;
  language: InvoiceLanguage;
  labels: InvoiceLabels;
  money: (cents: number) => string;
  cellText: (item: LineItem, column: InvoiceTableColumn) => string;
  lineItems: LineItem[];
  isFleetInvoice: boolean;
}

/**
 * Builds every row of the line table before the first one is drawn: the
 * header (bold, 9 pt), each line in its column styles, the discount sub-rows
 * (9 pt) and the driver subtotals of a fleet invoice (bold). The widths are
 * measured over all of them, so every page has the same columns.
 */
export function prepareLineTable(ctx: LineTableContext): PreparedLineTable {
  const { doc, textFonts, labels, money, cellText } = ctx;
  const columns = ctx.document.columns;
  const netIndex = columns.findIndex((c) => c.key === 'net');
  const headerValues = columns.map((c) =>
    isCustomInvoiceColumn(c) ? c.label[ctx.language] : labels.columns[c.key],
  );
  const header: InvoiceTableRow = {
    ...uniformTableRow(headerValues, textFonts(headerValues.join('\n')).bold, 9),
    captions: 'all',
  };
  const lines = new Map<LineItem, PreparedTableLine>();
  for (const item of ctx.lineItems) {
    const values = columns.map((c) => cellText(item, c));
    const row = { values, styles: invoiceCellStyles(columns, textFonts(values.join('\n'))) };
    let discount: InvoiceTableRow | null = null;
    if (item.discountKind != null && item.discountCents !== 0 && item.discountLabel != null) {
      const discountValues = columns.map((c, i) =>
        c.key === 'description'
          ? labels.discountRow.replace('{label}', item.discountLabel ?? '')
          : i === netIndex
            ? money(-item.discountCents)
            : '',
      );
      discount = uniformTableRow(discountValues, textFonts(discountValues.join('\n')).regular, 9);
    }
    lines.set(item, { row, discount });
  }
  const groups = ctx.isFleetInvoice
    ? groupLinesByDriver(ctx.lineItems).map((group) => {
        const name = group.fleetCards
          ? labels.fleetCards
          : group.driverName !== ''
            ? group.driverName
            : labels.unknownDriver;
        const label = labels.driverSubtotal.replace('{driver}', name);
        const subtotalValues = columns.map((c, i) =>
          c.key === 'description' || (i === 0 && netIndex !== 0)
            ? label
            : i === netIndex
              ? money(group.netCents)
              : '',
        );
        const subtotal: InvoiceTableRow = {
          ...uniformTableRow(subtotalValues, textFonts(subtotalValues.join('\n')).bold, 10),
          captions: subtotalValues.indexOf(label),
        };
        return { group, name, subtotal };
      })
    : null;
  const rows = [
    header,
    ...[...lines.values()].flatMap((line) =>
      line.discount == null ? [line.row] : [line.row, line.discount],
    ),
    ...(groups ?? []).map((g) => g.subtotal),
  ];
  return { header, lines, groups, measures: measureColumns(doc, rows, columns.length) };
}
