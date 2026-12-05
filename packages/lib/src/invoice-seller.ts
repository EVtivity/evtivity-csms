// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Invoice seller settings: the details printed in the "From" block of every
 * invoice and credit note PDF (driver and fleet invoices) next to
 * `company.name` and the company address (`company.street`, `company.city`,
 * `company.zip`, `company.state`, `company.country`). Every field is optional:
 * an empty value is left out of the PDF. Browser-safe, so the CSMS imports it
 * via `@evtivity/lib/invoice-seller`.
 */

/** The seller's VAT identification number (USt-IdNr.), country prefix first. */
export const COMPANY_VAT_ID_KEY = 'company.vatId';
/** The seller's tax number from the tax office (Steuernummer, EIN). */
export const COMPANY_TAX_NUMBER_KEY = 'company.taxNumber';
/**
 * The label printed before the VAT ID. Empty prints the template label of the
 * invoice language.
 */
export const COMPANY_VAT_ID_LABEL_KEY = 'company.vatIdLabel';
/**
 * The label printed before the tax number, for example "EIN". Empty prints the
 * template label of the invoice language.
 */
export const COMPANY_TAX_NUMBER_LABEL_KEY = 'company.taxNumberLabel';
/** The company registration number (trade register entry). */
export const COMPANY_REGISTRATION_NUMBER_KEY = 'company.registrationNumber';
/** The contact email printed on invoices. */
export const COMPANY_INVOICE_EMAIL_KEY = 'company.invoiceEmail';
/** The contact phone printed on invoices. */
export const COMPANY_INVOICE_PHONE_KEY = 'company.invoicePhone';
/**
 * The scheme of the seller's registered e-invoice endpoint (Peppol participant
 * id): an EAS code of four digits, for example 0088 (GLN), 9930 (German VAT ID),
 * 0151 (Australian ABN). Peppol BIS and PINT files need it.
 */
export const COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY = 'company.einvoiceEndpointScheme';
/** The seller's registered e-invoice endpoint id in that scheme. */
export const COMPANY_EINVOICE_ENDPOINT_ID_KEY = 'company.einvoiceEndpointId';

/**
 * Seller settings removed in v0.1.53, with their replacement. The release
 * migration moves a stored value and deletes these rows; writes of them are
 * refused.
 */
export const REMOVED_INVOICE_SELLER_SETTING_KEYS: Readonly<Record<string, string>> = {
  'company.taxId': `${COMPANY_VAT_ID_KEY} or ${COMPANY_TAX_NUMBER_KEY}`,
  'company.taxIdLabel': `${COMPANY_VAT_ID_LABEL_KEY} or ${COMPANY_TAX_NUMBER_LABEL_KEY}`,
};

/** Longest value accepted for each seller setting, in characters. */
export const INVOICE_SELLER_MAX_LENGTHS = {
  [COMPANY_VAT_ID_KEY]: 16,
  [COMPANY_VAT_ID_LABEL_KEY]: 40,
  [COMPANY_TAX_NUMBER_KEY]: 32,
  [COMPANY_TAX_NUMBER_LABEL_KEY]: 40,
  [COMPANY_REGISTRATION_NUMBER_KEY]: 100,
  [COMPANY_INVOICE_EMAIL_KEY]: 254,
  [COMPANY_INVOICE_PHONE_KEY]: 40,
  [COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY]: 4,
  [COMPANY_EINVOICE_ENDPOINT_ID_KEY]: 100,
} as const;

export type InvoiceSellerSettingKey = keyof typeof INVOICE_SELLER_MAX_LENGTHS;

export const INVOICE_SELLER_SETTING_KEYS = Object.keys(
  INVOICE_SELLER_MAX_LENGTHS,
) as InvoiceSellerSettingKey[];

export function isInvoiceSellerSettingKey(key: string): key is InvoiceSellerSettingKey {
  return Object.hasOwn(INVOICE_SELLER_MAX_LENGTHS, key);
}

/**
 * EU VAT IDs (VIES formats): two letters, then 2 to 14 letters or digits
 * (Greece uses EL). A tax ID without a country prefix belongs in
 * `company.taxNumber`.
 */
export const VAT_ID_PATTERN = /^[A-Z]{2}[0-9A-Z+*]{2,14}$/;

/** An EAS code (CEF Electronic Address Scheme): four digits. */
export const EINVOICE_ENDPOINT_SCHEME_PATTERN = /^\d{4}$/;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

/**
 * The value as stored: trimmed, one line. A VAT ID loses all whitespace and is
 * upper-cased. Returns null when it is not a string, holds a line break or
 * another control character, is longer than the key's limit, (invoice email)
 * is not empty and not an email address, (VAT ID) is not empty and does not
 * match `VAT_ID_PATTERN`, or (endpoint scheme) is not empty and not four digits.
 */
export function normalizeInvoiceSellerSetting(
  key: InvoiceSellerSettingKey,
  value: unknown,
): string | null {
  if (typeof value !== 'string') return null;
  if (CONTROL_CHARACTERS.test(value.trim())) return null;
  const trimmed =
    key === COMPANY_VAT_ID_KEY ? value.replace(/\s/g, '').toUpperCase() : value.trim();
  if (trimmed.length > INVOICE_SELLER_MAX_LENGTHS[key]) return null;
  if (key === COMPANY_INVOICE_EMAIL_KEY && trimmed !== '' && !EMAIL_PATTERN.test(trimmed)) {
    return null;
  }
  if (key === COMPANY_VAT_ID_KEY && trimmed !== '' && !VAT_ID_PATTERN.test(trimmed)) return null;
  if (
    key === COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY &&
    trimmed !== '' &&
    !EINVOICE_ENDPOINT_SCHEME_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

/**
 * The "From" line of the VAT ID or tax number. A company label, when set, wins
 * and prints exactly as typed in every invoice language. Otherwise the
 * template label of the invoice language prints, with "{id}" replaced.
 */
export function sellerTaxIdLine(
  value: string,
  companyLabel: string | null | undefined,
  templateLabel: string,
): string {
  const label = companyLabel?.trim() ?? '';
  if (label !== '') return `${label}: ${value}`;
  return templateLabel.replace('{id}', value);
}
