// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Invoice payment settings: the bank details printed in the "Payment
 * information" block of invoice PDFs (driver, fleet and member invoices), and
 * the switch for the EPC QR code (SEPA credit transfer, EPC069-12). Plain
 * settings, not secrets: they print on every invoice. An empty value is unset;
 * without an IBAN the block is left out. Browser-safe, so the CSMS imports it
 * via `@evtivity/lib/invoice-payment`.
 */

/** The account holder printed above the IBAN and named in the EPC QR code. */
export const COMPANY_BANK_ACCOUNT_HOLDER_KEY = 'company.bankAccountHolder';
/** The IBAN (ISO 13616), stored without spaces in upper case. */
export const COMPANY_IBAN_KEY = 'company.iban';
/** The BIC (ISO 9362), 8 or 11 characters, stored in upper case. */
export const COMPANY_BIC_KEY = 'company.bic';
/** The bank name printed under the BIC. */
export const COMPANY_BANK_NAME_KEY = 'company.bankName';
/** Whether EUR invoices with an open amount print the EPC QR code (default true). */
export const INVOICE_EPC_QR_ENABLED_KEY = 'invoice.epcQrEnabled';

/**
 * Longest value accepted for each bank detail, in characters. The holder
 * limit is the EPC beneficiary name limit; an IBAN has at most 34 characters.
 */
export const INVOICE_PAYMENT_MAX_LENGTHS = {
  [COMPANY_BANK_ACCOUNT_HOLDER_KEY]: 70,
  [COMPANY_IBAN_KEY]: 34,
  [COMPANY_BIC_KEY]: 11,
  [COMPANY_BANK_NAME_KEY]: 100,
} as const;

export type InvoicePaymentSettingKey = keyof typeof INVOICE_PAYMENT_MAX_LENGTHS;

export const INVOICE_PAYMENT_SETTING_KEYS = Object.keys(
  INVOICE_PAYMENT_MAX_LENGTHS,
) as InvoicePaymentSettingKey[];

export function isInvoicePaymentSettingKey(key: string): key is InvoicePaymentSettingKey {
  return Object.hasOwn(INVOICE_PAYMENT_MAX_LENGTHS, key);
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const IBAN_FORMAT = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;
const BIC_FORMAT = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

/** The ISO 13616 check: the rearranged IBAN, letters as 10 to 35, is 1 mod 97. */
function ibanChecksumValid(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /[0-9]/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/**
 * The IBAN as stored: spaces removed, upper case. Empty stays empty (unset).
 * Null when it is not a string, has the wrong format or length, or fails the
 * mod-97 checksum.
 */
export function normalizeIban(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const compact = value.replace(/\s+/g, '').toUpperCase();
  if (compact === '') return '';
  if (!IBAN_FORMAT.test(compact)) return null;
  return ibanChecksumValid(compact) ? compact : null;
}

/** The BIC as stored: spaces removed, upper case, 8 or 11 characters. Empty stays empty. */
export function normalizeBic(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const compact = value.replace(/\s+/g, '').toUpperCase();
  if (compact === '') return '';
  return BIC_FORMAT.test(compact) ? compact : null;
}

/**
 * The value as stored, or null when invalid: the IBAN and BIC normalized and
 * checked; the holder and bank name trimmed, one line, within their limit.
 */
export function normalizeInvoicePaymentSetting(
  key: InvoicePaymentSettingKey,
  value: unknown,
): string | null {
  if (key === COMPANY_IBAN_KEY) return normalizeIban(value);
  if (key === COMPANY_BIC_KEY) return normalizeBic(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (CONTROL_CHARACTERS.test(trimmed)) return null;
  if (trimmed.length > INVOICE_PAYMENT_MAX_LENGTHS[key]) return null;
  return trimmed;
}

/** An IBAN in groups of four for print, such as `DE89 3704 0044 0532 0130 00`. */
export function formatIban(iban: string): string {
  return iban.replace(/(.{4})(?=.)/g, '$1 ');
}

/**
 * The payment QR code of invoices that print no EPC QR code (another currency,
 * no IBAN, or the EPC code turned off): a plain text or an `https://` URL with
 * the variables `{invoiceNumber}`, `{amount}` (decimal with a dot) and
 * `{currency}`. Empty prints no QR code.
 */
export const INVOICE_PAYMENT_QR_FALLBACK_KEY = 'invoice.paymentQrFallback';
/** Whether driver invoice and credit note emails carry the PDF (default false). */
export const INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY = 'invoice.attachPdfToDriverEmail';

/** The longest fallback QR text, after the variables are replaced. */
export const PAYMENT_QR_FALLBACK_MAX_LENGTH = 300;
export const PAYMENT_QR_FALLBACK_VARIABLES = ['invoiceNumber', 'amount', 'currency'] as const;
export type PaymentQrFallbackVariable = (typeof PAYMENT_QR_FALLBACK_VARIABLES)[number];

/** The longest value each variable can take: an invoice number, 999999999.99, an ISO code. */
const LONGEST_VALUES: Record<PaymentQrFallbackVariable, string> = {
  invoiceNumber: 'X'.repeat(50),
  amount: '999999999.99',
  currency: 'EUR',
};

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const UNSAFE_SCHEME = /^\s*(javascript|data|vbscript|file|blob):/i;

/** The text with each `{variable}` replaced; unknown names stay as written. */
export function substitutePaymentQrFallback(
  template: string,
  values: Record<PaymentQrFallbackVariable, string>,
): string {
  return template.replace(/\{([A-Za-z]+)\}/g, (match, name: string) =>
    (PAYMENT_QR_FALLBACK_VARIABLES as readonly string[]).includes(name)
      ? values[name as PaymentQrFallbackVariable]
      : match,
  );
}

/**
 * The fallback QR template as stored: trimmed, one line, only the three
 * variables, at most 300 characters with the longest values put in, and a
 * URL only with `https://`. Null when it is not valid.
 */
export function normalizePaymentQrFallback(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return '';
  if (CONTROL_CHARACTERS.test(trimmed)) return null;
  for (const match of trimmed.matchAll(/\{([^{}]*)\}/g)) {
    if (!(PAYMENT_QR_FALLBACK_VARIABLES as readonly string[]).includes(match[1] ?? '')) return null;
  }
  const longest = substitutePaymentQrFallback(trimmed, LONGEST_VALUES);
  if (longest.length > PAYMENT_QR_FALLBACK_MAX_LENGTH) return null;
  if (UNSAFE_SCHEME.test(trimmed)) return null;
  if (URL_SCHEME.test(trimmed)) {
    if (!trimmed.toLowerCase().startsWith('https://')) return null;
    if (!URL.canParse(longest)) return null;
  }
  return trimmed;
}

/** The QR payload of an invoice, or null when the fallback is empty. */
export function paymentQrFallbackPayload(
  template: string,
  invoice: { invoiceNumber: string; totalCents: number; currency: string },
): string | null {
  if (template === '') return null;
  const cents = Math.abs(invoice.totalCents);
  const amount = `${invoice.totalCents < 0 ? '-' : ''}${String(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;
  const payload = substitutePaymentQrFallback(template, {
    invoiceNumber: invoice.invoiceNumber,
    amount,
    currency: invoice.currency.toUpperCase(),
  });
  return payload.length <= PAYMENT_QR_FALLBACK_MAX_LENGTH ? payload : null;
}
