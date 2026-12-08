// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { compileAllowedTemplate, createLogger, vatPercentFromFraction } from '@evtivity/lib';
import {
  describeInvoiceLine,
  invoiceLineSession,
  invoiceLineVariables,
} from '@evtivity/lib/invoice-line-description';
import type { InvoiceLineFormatters } from '@evtivity/lib/invoice-line-description';
import {
  formatInvoiceAmount,
  formatInvoiceMoney,
  formatInvoiceNumber,
  formatInvoiceNumberUpTo,
} from '@evtivity/lib/invoice-number-format';
import { isCustomInvoiceColumn } from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceCustomColumnKey,
  InvoiceNumberFormat,
  InvoiceTableColumn,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceDetail } from './invoice.service.js';
import type { InvoiceLabels, InvoiceLanguage } from './invoice-labels.js';

const logger = createLogger('invoice-layout');

type LineItem = InvoiceDetail['lineItems'][number];

export interface InvoiceCellContext {
  invoiceId: string;
  currency: string;
  language: InvoiceLanguage;
  format: InvoiceNumberFormat;
  labels: InvoiceLabels;
  document: Pick<InvoiceTemplateDocument, 'columns' | 'description'>;
  formatters: InvoiceLineFormatters;
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${String(hours)}h ${String(minutes % 60)}m` : `${String(minutes)}m`;
}

const FEE_COMPONENT = {
  energyFee: 'energy',
  timeFee: 'time',
  sessionFee: 'sessionFee',
  idleFee: 'idleFee',
} as const;

/**
 * The text of each line table cell: the column's own value in its format
 * (decimals, unit), the Description from the template's parts, and each
 * custom column's operator text with the line variables. A column at its
 * default format prints what version 1 printed.
 */
export function createInvoiceCellText(
  ctx: InvoiceCellContext,
): (item: LineItem, column: InvoiceTableColumn) => string {
  const { currency, language, format, labels, formatters } = ctx;
  const customRenderers = new Map<InvoiceCustomColumnKey, (item: LineItem) => string>();
  for (const custom of ctx.document.columns) {
    if (!isCustomInvoiceColumn(custom)) continue;
    const customText = custom.text;
    let renderCustom: (item: LineItem) => string = () => customText;
    try {
      const template = compileAllowedTemplate(customText, { noEscape: true });
      renderCustom = (item) => template(invoiceLineVariables(item.metadata, formatters));
    } catch (err) {
      logger.warn(
        { err, invoiceId: ctx.invoiceId, column: custom.key },
        'Invoice custom column text not allowed, printed as written',
      );
    }
    customRenderers.set(custom.key, renderCustom);
  }

  const money = (cents: number, column: InvoiceTableColumn): string => {
    const { decimals, showUnit } = column.format;
    if (decimals == null && showUnit) return formatInvoiceAmount(cents, currency, language, format);
    return formatInvoiceMoney(cents / 100, currency, language, format, {
      fractionDigits: decimals,
      symbol: showUnit,
    });
  };
  const number = (value: number, upTo: number, column: InvoiceTableColumn): string =>
    column.format.decimals == null
      ? formatInvoiceNumberUpTo(value, upTo, language, format)
      : formatInvoiceNumber(value, column.format.decimals, language, format);

  return (item, column) => {
    const session = invoiceLineSession(item.metadata);
    const discounted = item.discountKind != null && item.listNetCents != null;
    const net = discounted ? (item.listNetCents ?? item.totalCents) : item.totalCents;
    switch (column.key) {
      case 'description':
        return describeInvoiceLine(
          labels,
          item.description,
          item.metadata,
          ctx.document.description,
          formatters,
        );
      case 'custom':
      case 'custom2':
      case 'custom3':
      case 'custom4':
      case 'custom5':
        return customRenderers.get(column.key)?.(item) ?? '';
      case 'quantity': {
        const qty = Number(item.quantity);
        return Number.isNaN(qty) ? item.quantity : number(qty, 3, column);
      }
      case 'unitPrice':
        return money(discounted ? net : item.unitPriceCents, column);
      case 'net':
        return money(net, column);
      case 'taxRate': {
        const rate = number(vatPercentFromFraction(Number(item.taxRate)), 2, column);
        return column.format.showUnit ? labels.taxRateValue.replace('{rate}', rate) : rate;
      }
      case 'tax':
        return money(item.taxCents, column);
      case 'gross':
        return money(item.totalCents + item.taxCents, column);
      case 'date':
        return session.startedAt != null ? formatters.date(session.startedAt) : '';
      case 'startTime':
        return session.startedAt != null ? formatters.time(session.startedAt) : '';
      case 'endTime':
        return session.endedAt != null ? formatters.time(session.endedAt) : '';
      case 'duration':
        return formatDuration(session.durationSeconds);
      case 'site':
        return session.siteName ?? '';
      case 'station':
        return session.stationName ?? '';
      case 'unit':
        return session.unitName ?? '';
      case 'evse':
        return session.evseId != null ? String(session.evseId) : '';
      case 'connector':
        return session.connectorId != null ? String(session.connectorId) : '';
      case 'token':
        return session.tokenLabel ?? '';
      case 'driver':
        return session.driverName ?? '';
      case 'energyKwh': {
        if (session.energyWh == null) return '';
        const kwh = formatInvoiceNumber(
          session.energyWh / 1000,
          column.format.decimals ?? 2,
          language,
          format,
        );
        return column.format.showUnit ? `${kwh} kWh` : kwh;
      }
      case 'pricePerKwh': {
        if (session.pricePerKwh == null) return '';
        const price = Number(session.pricePerKwh);
        return column.format.showUnit
          ? formatInvoiceMoney(price, currency, language, format, {
              fractionDigits: column.format.decimals,
              maxFractionDigits: 4,
              symbol: true,
            })
          : number(price, 4, column);
      }
      case 'energyFee':
      case 'timeFee':
      case 'sessionFee':
      case 'idleFee': {
        const value = session.components?.[FEE_COMPONENT[column.key]];
        return value != null ? money(value, column) : '';
      }
      case 'transactionId':
        return session.transactionId ?? '';
      case 'tariff':
        return session.tariffName ?? '';
    }
  };
}
