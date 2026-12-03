// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { normalizePaymentQrFallback, paymentQrFallbackPayload } from '../invoice-payment.js';

describe('payment QR fallback', () => {
  it('accepts text, an https URL and the three variables', () => {
    expect(normalizePaymentQrFallback('  Pay {amount} {currency} ref {invoiceNumber} ')).toBe(
      'Pay {amount} {currency} ref {invoiceNumber}',
    );
    expect(
      normalizePaymentQrFallback('https://pay.example/i?n={invoiceNumber}&a={amount}&c={currency}'),
    ).toBe('https://pay.example/i?n={invoiceNumber}&a={amount}&c={currency}');
    expect(normalizePaymentQrFallback('')).toBe('');
  });

  it.each([
    'http://pay.example/{invoiceNumber}',
    'ftp://pay.example/x',
    'javascript:alert(1)',
    'data:text/html,x',
    'Pay {secret}',
    'line\nbreak',
    'x'.repeat(301),
    `https://pay.example/${'x'.repeat(250)}{invoiceNumber}`,
  ])('refuses %s', (value) => {
    expect(normalizePaymentQrFallback(value)).toBeNull();
  });

  it('substitutes the snapshot amounts with a dot', () => {
    expect(
      paymentQrFallbackPayload('https://pay.example/{invoiceNumber}?a={amount}&c={currency}', {
        invoiceNumber: 'INV-1',
        totalCents: 123456,
        currency: 'usd',
      }),
    ).toBe('https://pay.example/INV-1?a=1234.56&c=USD');
    expect(
      paymentQrFallbackPayload('', { invoiceNumber: 'INV-1', totalCents: 1, currency: 'EUR' }),
    ).toBeNull();
  });
});
