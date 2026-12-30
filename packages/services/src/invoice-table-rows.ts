// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_CELL_PADDING } from '@evtivity/lib/invoice-table-layout';
import type { InvoiceColumnMeasure } from '@evtivity/lib/invoice-table-layout';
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
  /** The cells that hold a caption or a name, which may wrap in a number column too. */
  captions?: 'all' | number;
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
 * The widths of each column's texts over every row, in the font and size they
 * print in, plus the cell padding: the widest line (the caption included), the
 * widest value, and the widest word of the values and of all texts.
 */
export function measureColumns(
  doc: PDFKit.PDFDocument,
  rows: readonly InvoiceTableRow[],
  columnCount: number,
): InvoiceColumnMeasure[] {
  const measures = Array.from({ length: columnCount }, () => ({
    natural: INVOICE_CELL_PADDING,
    value: 0,
    valueWord: 0,
    word: 0,
  }));
  for (const row of rows) {
    measures.forEach((measure, i) => {
      const value = row.values[i] ?? '';
      const style = row.styles[i];
      if (value === '' || style == null) return;
      doc.font(style.font).fontSize(style.size);
      for (const line of value.split('\n')) {
        const width = doc.widthOfString(line) + INVOICE_CELL_PADDING;
        measure.natural = Math.max(measure.natural, width);
        // A no-break space keeps an amount and its currency together.
        const words = line.split(/[ \t]+/).map((word) => doc.widthOfString(word));
        const word = Math.max(...words) + INVOICE_CELL_PADDING;
        measure.word = Math.max(measure.word, word);
        if (row.captions === 'all' || row.captions === i) continue;
        measure.value = Math.max(measure.value, width);
        measure.valueWord = Math.max(measure.valueWord, word);
      }
    });
  }
  return measures;
}
