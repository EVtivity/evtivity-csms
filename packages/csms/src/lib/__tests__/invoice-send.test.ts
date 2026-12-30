// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { invoiceIssuedToast, invoiceSendQuestion, invoiceSentToast } from '../invoice-send';

const t = ((key: string) => key) as unknown as TFunction;

it('says "sent" only when an email went out', () => {
  expect(invoiceSentToast({ emailed: true }, 'sent', t)).toEqual({
    variant: 'success',
    title: 'sent',
  });
  expect(invoiceSentToast({ emailed: false }, 'sent', t)).toMatchObject({
    variant: 'warning',
    title: 'invoices.notEmailed',
  });
});

it('says after an issue whether the email is missing an address or was refused', () => {
  const texts = { emailed: 'emailed', noRecipient: 'add a contact' };
  expect(invoiceIssuedToast({ emailed: true, noRecipient: false }, texts, t)).toEqual({
    variant: 'success',
    title: 'emailed',
  });
  expect(invoiceIssuedToast({ emailed: false, noRecipient: true }, texts, t)).toEqual({
    variant: 'warning',
    title: 'add a contact',
  });
  expect(invoiceIssuedToast({ emailed: false, noRecipient: false }, texts, t)).toEqual({
    variant: 'warning',
    title: 'fleets.invoices.emailFailed',
  });
});

describe('the question before an invoice is emailed', () => {
  const words = ((key: string, values?: Record<string, string>) =>
    [key.replace('invoices.', ''), ...Object.values(values ?? {})].join(
      '|',
    )) as unknown as TFunction;
  const anna = { firstName: 'Anna', lastName: 'Berg', email: 'anna@example.test' };

  it('names the driver and the email address', () => {
    const target = { number: 'INV-1', fleetName: null, driver: anna, withPdf: false };
    expect(invoiceSendQuestion(target, words)).toBe(
      'confirmSend|INV-1|Anna Berg (anna@example.test)',
    );
    expect(invoiceSendQuestion({ ...target, withPdf: true }, words)).toBe(
      'confirmSendPdf|INV-1|Anna Berg (anna@example.test)',
    );
  });

  it('names the fleet and every email address of its billing contacts, never the driver', () => {
    expect(
      invoiceSendQuestion(
        {
          number: 'INV-1',
          fleetName: 'Acme',
          fleetEmails: ['ap@acme.example', 'cfo@acme.example'],
          driver: anna,
          withPdf: true,
        },
        words,
      ),
    ).toBe('confirmSendPdf|INV-1|billingContactsOf|Acme (ap@acme.example, cfo@acme.example)');
  });

  it('claims no email address where there is none', () => {
    const target = { number: 'INV-1', withPdf: true };
    expect(
      invoiceSendQuestion({ ...target, fleetName: null, driver: { ...anna, email: null } }, words),
    ).toBe('confirmSendPdf|INV-1|Anna Berg');
    expect(invoiceSendQuestion({ ...target, fleetName: null, driver: null }, words)).toBe(
      'confirmSendPdf|INV-1|theDriver',
    );
    expect(invoiceSendQuestion({ ...target, fleetName: 'Acme', fleetEmails: [] }, words)).toBe(
      'confirmSendPdf|INV-1|billingContactsOf|Acme',
    );
  });
});
