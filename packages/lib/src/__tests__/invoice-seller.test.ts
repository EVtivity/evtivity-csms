// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  COMPANY_EINVOICE_ENDPOINT_ID_KEY,
  COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  COMPANY_INVOICE_EMAIL_KEY,
  COMPANY_INVOICE_PHONE_KEY,
  COMPANY_REGISTRATION_NUMBER_KEY,
  COMPANY_TAX_NUMBER_KEY,
  COMPANY_TAX_NUMBER_LABEL_KEY,
  COMPANY_VAT_ID_KEY,
  COMPANY_VAT_ID_LABEL_KEY,
  INVOICE_SELLER_MAX_LENGTHS,
  INVOICE_SELLER_SETTING_KEYS,
  REMOVED_INVOICE_SELLER_SETTING_KEYS,
  isInvoiceSellerSettingKey,
  normalizeInvoiceSellerSetting,
  sellerTaxIdLine,
} from '../invoice-seller.js';

describe('invoice seller settings', () => {
  it('lists the nine seller keys', () => {
    expect(INVOICE_SELLER_SETTING_KEYS).toEqual([
      COMPANY_VAT_ID_KEY,
      COMPANY_VAT_ID_LABEL_KEY,
      COMPANY_TAX_NUMBER_KEY,
      COMPANY_TAX_NUMBER_LABEL_KEY,
      COMPANY_REGISTRATION_NUMBER_KEY,
      COMPANY_INVOICE_EMAIL_KEY,
      COMPANY_INVOICE_PHONE_KEY,
      COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
      COMPANY_EINVOICE_ENDPOINT_ID_KEY,
    ]);
    expect(COMPANY_VAT_ID_KEY).toBe('company.vatId');
    expect(COMPANY_TAX_NUMBER_KEY).toBe('company.taxNumber');
    expect(COMPANY_VAT_ID_LABEL_KEY).toBe('company.vatIdLabel');
    expect(COMPANY_TAX_NUMBER_LABEL_KEY).toBe('company.taxNumberLabel');
    expect(isInvoiceSellerSettingKey('company.vatId')).toBe(true);
    expect(isInvoiceSellerSettingKey('company.taxNumber')).toBe(true);
    expect(isInvoiceSellerSettingKey('company.taxId')).toBe(false);
    expect(isInvoiceSellerSettingKey('company.taxIdLabel')).toBe(false);
    expect(Object.keys(REMOVED_INVOICE_SELLER_SETTING_KEYS)).toEqual([
      'company.taxId',
      'company.taxIdLabel',
    ]);
    expect(REMOVED_INVOICE_SELLER_SETTING_KEYS['company.taxId']).toBe(
      'company.vatId or company.taxNumber',
    );
    expect(REMOVED_INVOICE_SELLER_SETTING_KEYS['company.taxIdLabel']).toBe(
      'company.vatIdLabel or company.taxNumberLabel',
    );
    expect(isInvoiceSellerSettingKey('company.name')).toBe(false);
    expect(isInvoiceSellerSettingKey('toString')).toBe(false);
  });

  it('trims values and keeps empty ones', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, '  12/345/67890 ')).toBe(
      '12/345/67890',
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, '')).toBe('');
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, '')).toBe('');
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, '   ')).toBe('');
    expect(normalizeInvoiceSellerSetting(COMPANY_INVOICE_EMAIL_KEY, '  ')).toBe('');
    expect(normalizeInvoiceSellerSetting(COMPANY_REGISTRATION_NUMBER_KEY, 'HRB 12345')).toBe(
      'HRB 12345',
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, '统一社会信用代码')).toBe(
      '统一社会信用代码',
    );
  });

  it('accepts a value at the length limit and rejects one over it', () => {
    for (const key of INVOICE_SELLER_SETTING_KEYS) {
      if (
        key === COMPANY_INVOICE_EMAIL_KEY ||
        key === COMPANY_VAT_ID_KEY ||
        key === COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY
      ) {
        continue;
      }
      const max = INVOICE_SELLER_MAX_LENGTHS[key];
      expect(normalizeInvoiceSellerSetting(key, 'x'.repeat(max))).toBe('x'.repeat(max));
      expect(normalizeInvoiceSellerSetting(key, 'x'.repeat(max + 1))).toBeNull();
    }
  });

  it('takes an e-invoice endpoint scheme of four digits only', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, ' 0088 ')).toBe(
      '0088',
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, '')).toBe('');
    expect(normalizeInvoiceSellerSetting(COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, 'EM')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, '088')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, '00888')).toBeNull();
  });

  it('rejects line breaks, control characters and non-strings', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, '12\n34')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'DE123\n456')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'DE123\t456')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_INVOICE_PHONE_KEY, '+49\t30')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 42)).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, null)).toBeNull();
  });

  it('checks the invoice email format', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_INVOICE_EMAIL_KEY, 'billing@acme.example')).toBe(
      'billing@acme.example',
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_INVOICE_EMAIL_KEY, 'billing')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_INVOICE_EMAIL_KEY, 'a b@acme.example')).toBeNull();
  });

  it('normalizes a VAT ID: whitespace stripped, upper-cased', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, ' de 123 456 789 ')).toBe(
      'DE123456789',
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'el123456789')).toBe('EL123456789');
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'ATU12345678')).toBe('ATU12345678');
  });

  it('refuses a VAT ID without a country prefix or outside the length range', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, '123456789')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'de123')).toBe('DE123');
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'DE1')).toBeNull();
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'DE-123456789')).toBeNull();
    // 16 characters is the limit: 2 letters and 14 more.
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'NL' + '1'.repeat(14))).toBe(
      'NL' + '1'.repeat(14),
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_VAT_ID_KEY, 'NL' + '1'.repeat(15))).toBeNull();
  });

  it('refuses a tax number over 32 characters', () => {
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, '1'.repeat(32))).toBe(
      '1'.repeat(32),
    );
    expect(normalizeInvoiceSellerSetting(COMPANY_TAX_NUMBER_KEY, '1'.repeat(33))).toBeNull();
  });

  it('normalizes a tax label: trimmed, one line, at most 40 characters, empty allowed', () => {
    for (const key of [COMPANY_VAT_ID_LABEL_KEY, COMPANY_TAX_NUMBER_LABEL_KEY] as const) {
      expect(INVOICE_SELLER_MAX_LENGTHS[key]).toBe(40);
      expect(normalizeInvoiceSellerSetting(key, '  EIN ')).toBe('EIN');
      // Kept as typed: no case change, inner spaces kept.
      expect(normalizeInvoiceSellerSetting(key, 'ust-IdNr. ')).toBe('ust-IdNr.');
      expect(normalizeInvoiceSellerSetting(key, 'Tax  ID')).toBe('Tax  ID');
      expect(normalizeInvoiceSellerSetting(key, '')).toBe('');
      expect(normalizeInvoiceSellerSetting(key, '   ')).toBe('');
      expect(normalizeInvoiceSellerSetting(key, 'x'.repeat(40))).toBe('x'.repeat(40));
      expect(normalizeInvoiceSellerSetting(key, 'x'.repeat(41))).toBeNull();
      expect(normalizeInvoiceSellerSetting(key, 'E\nIN')).toBeNull();
      expect(normalizeInvoiceSellerSetting(key, 'E\u0007IN')).toBeNull();
      expect(normalizeInvoiceSellerSetting(key, 1)).toBeNull();
    }
  });
});

describe('sellerTaxIdLine', () => {
  it('prints a set company label exactly as typed in every language', () => {
    expect(sellerTaxIdLine('12-3456789', 'EIN', 'Tax ID: {id}')).toBe('EIN: 12-3456789');
    expect(sellerTaxIdLine('12-3456789', 'EIN', '税号：{id}')).toBe('EIN: 12-3456789');
    expect(sellerTaxIdLine('DE123456789', ' USt-IdNr. ', 'VAT ID: {id}')).toBe(
      'USt-IdNr.: DE123456789',
    );
  });

  it('prints the template label of the invoice language when the company label is empty', () => {
    expect(sellerTaxIdLine('12/345/67890', '', 'Steuernummer: {id}')).toBe(
      'Steuernummer: 12/345/67890',
    );
    expect(sellerTaxIdLine('12/345/67890', '  ', 'Tax ID: {id}')).toBe('Tax ID: 12/345/67890');
    expect(sellerTaxIdLine('12/345/67890', null, '税号：{id}')).toBe('税号：12/345/67890');
    expect(sellerTaxIdLine('12/345/67890', undefined, 'Tax ID: {id}')).toBe('Tax ID: 12/345/67890');
  });
});
