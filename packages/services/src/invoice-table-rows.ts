// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_CELL_PADDING } from '@evtivity/lib/invoice-table-layout';
import type { InvoiceTableColumn } from '@evtivity/lib/invoice-template-document';
import { invoiceFontFace } from './invoice-fonts.js';
import type { InvoicePdfFonts } from './invoice-fonts.js';

/** How one line table cell prints. */
export interface InvoiceCellStyle {
  font: string;
  size: number;
  underline: boolean;
}

/** One row of the line table: a text and a style per column. */
export interface InvoiceTableRow {
  values: string[];
  styles: InvoiceCellStyle[];
}

/** The font size of a cell: 10 pt, 9 pt for a small column. */
export function invoiceCellSize(column: InvoiceTableColumn): number {
  return column.format.size === 'small' ? 9 : 10;
}

/**
 * The style of each cell of a line: the face of the column's weight and
 * italic switch in the fonts that draw the line's text, its size and underline.
 */
export function invoiceCellStyles(
  columns: readonly InvoiceTableColumn[],
  fonts: InvoicePdfFonts,
): InvoiceCellStyle[] {
  return columns.map((column) => ({
    font: fonts[invoiceFontFace(column.format.weight === 'bold', column.format.italic)],
    size: invoiceCellSize(column),
    underline: column.format.underline,
  }));
}

/** A row whose cells all print in one font and size, without underline. */
export function uniformTableRow(values: string[], font: string, size: number): InvoiceTableRow {
  return { values, styles: values.map(() => ({ font, size, underline: false })) };
}

/**
 * The natural width of each column: its widest text line over every row (the
 * header included) in the font and size it prints in, plus the cell padding.
 */
export function naturalColumnWidths(
  doc: PDFKit.PDFDocument,
  rows: readonly InvoiceTableRow[],
  columnCount: number,
): number[] {
  const widths = Array.from({ length: columnCount }, () => 0);
  for (const row of rows) {
    for (let i = 0; i < columnCount; i++) {
      const value = row.values[i] ?? '';
      const style = row.styles[i];
      if (value === '' || style == null) continue;
      doc.font(style.font).fontSize(style.size);
      for (const line of value.split('\n')) {
        widths[i] = Math.max(widths[i] ?? 0, doc.widthOfString(line));
      }
    }
  }
  return widths.map((width) => width + INVOICE_CELL_PADDING);
}
