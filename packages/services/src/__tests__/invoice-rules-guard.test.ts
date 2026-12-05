// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { AppError } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import {
  InvoiceRulesMissingError,
  assertInvoiceRulesMet,
  invoiceIssueFacts,
} from '../invoice-rules-guard.js';
import type { InvoiceRulesIssueInput } from '../invoice-rules-guard.js';

const { raiseInvoiceIssueAlert } = vi.hoisted(() => ({ raiseInvoiceIssueAlert: vi.fn() }));
vi.mock('@evtivity/database', () => ({ raiseInvoiceIssueAlert }));

beforeEach(() => {
  raiseInvoiceIssueAlert.mockClear();
});

function logger(): ServiceLogger & {
  error: Mock<ServiceLogger['error']>;
  warn: Mock<ServiceLogger['warn']>;
} {
  return {
    info: vi.fn<ServiceLogger['info']>(),
    warn: vi.fn<ServiceLogger['warn']>(),
    error: vi.fn<ServiceLogger['error']>(),
    debug: vi.fn<ServiceLogger['debug']>(),
  };
}

function copy(): InvoiceTemplateDocument {
  return structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
}

function hidden(...types: string[]): InvoiceTemplateDocument {
  const doc = copy();
  doc.blocks = doc.blocks.map((b) => (types.includes(b.type) ? { ...b, visible: false } : b));
  return doc;
}

function input(overrides: Partial<InvoiceRulesIssueInput> = {}): InvoiceRulesIssueInput {
  return {
    invoiceId: 'inv_1',
    invoiceNumber: 'INV-202612-0001',
    templateRevisionId: 'ivr_9',
    document: copy(),
    snapshot: { language: 'en', seller: { country: 'DE' }, reverseCharge: false },
    invoice: {
      kind: 'invoice',
      fleetId: 'flt_1',
      memberBilled: false,
      currency: 'EUR',
      totalCents: 50_000,
    },
    lines: [{ taxRate: '0.19' }],
    ...overrides,
  };
}

describe('invoice issue facts', () => {
  it('reads a fleet invoice as a business buyer and a member or driver invoice as a consumer', () => {
    expect(invoiceIssueFacts(input()).buyer).toBe('business');
    const member = input();
    member.invoice = { ...member.invoice, memberBilled: true };
    expect(invoiceIssueFacts(member).buyer).toBe('consumer');
    const driver = input();
    driver.invoice = { ...driver.invoice, fleetId: null };
    expect(invoiceIssueFacts(driver).buyer).toBe('consumer');
  });

  it('takes the kind, currency, total, language and a 0 % line', () => {
    const credit = input({
      snapshot: { language: 'de', seller: { country: 'DE' }, reverseCharge: false },
      lines: [{ taxRate: '0.19' }, { taxRate: '0' }],
    });
    credit.invoice = { ...credit.invoice, kind: 'credit_note', currency: 'eur', totalCents: -500 };
    expect(invoiceIssueFacts(credit)).toEqual({
      kind: 'credit_note',
      buyer: 'business',
      currency: 'EUR',
      totalCents: -500,
      zeroRateLine: true,
      reverseCharge: false,
      language: 'de',
    });
    expect(invoiceIssueFacts(input({ lines: [{ taxRate: 0.07 }] })).zeroRateLine).toBe(false);
  });

  it('takes reverse charge from the snapshot', () => {
    const rc = input({
      snapshot: { language: 'de', seller: { country: 'DE' }, reverseCharge: true },
      lines: [{ taxRate: '0' }],
    });
    expect(invoiceIssueFacts(rc).reverseCharge).toBe(true);
  });

  it('issues a reverse charge invoice under every EU profile with the default documents', () => {
    for (const country of ['DE', 'FR', 'GB']) {
      for (const document of Object.values(DEFAULT_INVOICE_DOCUMENTS)) {
        const log = logger();
        const rc = input({
          document,
          snapshot: { language: 'en', seller: { country }, reverseCharge: true },
          lines: [{ taxRate: '0' }],
        });
        expect(() => {
          assertInvoiceRulesMet(rc, log);
        }).not.toThrow();
        expect(log.error).not.toHaveBeenCalled();
      }
    }
  });
});

describe('invoice issue rules guard', () => {
  it.each([
    ['DE', 'EUR'],
    ['FR', 'EUR'],
    ['PL', 'PLN'],
    ['GB', 'GBP'],
    ['AU', 'AUD'],
    ['CA', 'CAD'],
    ['US', 'USD'],
    [null, 'USD'],
  ])('issues the default documents for a company in %s', (country, currency) => {
    for (const document of Object.values(DEFAULT_INVOICE_DOCUMENTS)) {
      for (const kind of ['invoice', 'credit_note'] as const) {
        const log = logger();
        const issue = input({
          document,
          snapshot: { language: 'en', seller: { country }, reverseCharge: false },
        });
        issue.invoice = { ...issue.invoice, kind, currency };
        expect(() => {
          assertInvoiceRulesMet(issue, log);
        }).not.toThrow();
        expect(log.error).not.toHaveBeenCalled();
      }
    }
  });

  it('refuses a German fleet invoice without the tax summary, with the missing item and its source', () => {
    const log = logger();
    let thrown: unknown;
    try {
      assertInvoiceRulesMet(input({ document: hidden('taxSummary') }), log);
    } catch (err: unknown) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InvoiceRulesMissingError);
    expect(thrown).toBeInstanceOf(AppError);
    const error = thrown as InvoiceRulesMissingError;
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('INVOICE_RULES_MISSING');
    expect(error.profile).toBe('de');
    expect(error.missing).toEqual([{ key: 'netPerRate', source: '§ 14 Abs. 4 Nr. 7 UStG' }]);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: 'inv_1',
        invoiceNumber: 'INV-202612-0001',
        templateRevisionId: 'ivr_9',
        profile: 'de',
        missing: ['netPerRate'],
      }),
      expect.stringContaining('refused'),
    );
  });

  it('issues a German driver invoice without the tax summary, which § 14 Abs. 4 UStG does not bind', () => {
    const issue = input({ document: hidden('taxSummary') });
    issue.invoice = { ...issue.invoice, fleetId: null };
    expect(() => {
      assertInvoiceRulesMet(issue, logger());
    }).not.toThrow();
  });

  it('issues a 0 % line without an exemption note, warns and raises the alert (OD-17)', () => {
    const document = copy();
    document.texts.en.zeroRateNote = 'Exempt';
    const de = input({
      document,
      snapshot: { language: 'de', seller: { country: 'DE' }, reverseCharge: false },
      lines: [{ taxRate: '0' }],
    });
    const log = logger();
    expect(() => {
      assertInvoiceRulesMet(de, log);
    }).not.toThrow();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv_1', language: 'de', profile: 'de' }),
      expect.stringContaining('exemption note'),
    );
    expect(log.error).not.toHaveBeenCalled();
    expect(raiseInvoiceIssueAlert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'exemption_note_missing', invoiceNumber: 'INV-202612-0001' }),
    );
    raiseInvoiceIssueAlert.mockClear();
    const en = {
      ...de,
      snapshot: { language: 'en' as const, seller: { country: 'DE' }, reverseCharge: false },
    };
    const quiet = logger();
    assertInvoiceRulesMet(en, quiet);
    expect(quiet.warn).not.toHaveBeenCalled();
    expect(raiseInvoiceIssueAlert).not.toHaveBeenCalled();
  });

  it('issues a credit note of an invoice issued before the update with a 0 % line (OD-17)', () => {
    const log = logger();
    expect(() => {
      assertInvoiceRulesMet(
        input({
          invoice: {
            kind: 'credit_note',
            fleetId: 'flt_1',
            memberBilled: false,
            currency: 'EUR',
            totalCents: -500,
          },
          lines: [{ taxRate: '0' }],
        }),
        log,
      );
    }).not.toThrow();
  });

  it('still refuses another missing item and raises its alert', () => {
    expect(() => {
      assertInvoiceRulesMet(input({ document: hidden('taxSummary') }), logger());
    }).toThrow(InvoiceRulesMissingError);
    expect(raiseInvoiceIssueAlert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rules_missing', templateRevisionId: 'ivr_9' }),
    );
  });

  it('never refuses for a warn item', () => {
    const log = logger();
    expect(() => {
      assertInvoiceRulesMet(
        input({
          document: hidden('sessionTable', 'totals'),
          snapshot: { language: 'en', seller: { country: 'US' }, reverseCharge: false },
        }),
        log,
      );
    }).not.toThrow();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("takes the template's profile over the seller country", () => {
    const document = hidden('taxSummary');
    document.rulesProfile = 'general';
    expect(() => {
      assertInvoiceRulesMet(input({ document }), logger());
    }).not.toThrow();
    const eu = hidden('taxSummary');
    eu.rulesProfile = 'eu';
    expect(() => {
      assertInvoiceRulesMet(
        input({
          document: eu,
          snapshot: { language: 'en', seller: { country: 'US' }, reverseCharge: false },
        }),
        logger(),
      );
    }).toThrow(InvoiceRulesMissingError);
  });

  it('refuses a credit note without the credited invoice reference under the EU base', () => {
    const issue = input({
      document: hidden('creditNoteReference'),
      snapshot: { language: 'en', seller: { country: 'FR' }, reverseCharge: false },
    });
    expect(() => {
      assertInvoiceRulesMet(issue, logger());
    }).not.toThrow();
    issue.invoice = { ...issue.invoice, kind: 'credit_note', totalCents: -50_000 };
    expect(() => {
      assertInvoiceRulesMet(issue, logger());
    }).toThrow(InvoiceRulesMissingError);
  });
});

describe('invoice issue in another currency than the national one', () => {
  it.each([
    ['DE', 'USD', 'EUR'],
    ['FR', 'CHF', 'EUR'],
    ['GB', 'EUR', 'GBP'],
  ])(
    'issues a %s invoice in %s and logs the missing %s tax amount once at warn',
    (country, currency, national) => {
      const log = logger();
      const issue = input({
        snapshot: { language: 'en', seller: { country }, reverseCharge: false },
      });
      issue.invoice = { ...issue.invoice, currency };
      expect(() => {
        assertInvoiceRulesMet(issue, log);
      }).not.toThrow();
      expect(log.error).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          invoiceId: 'inv_1',
          invoiceNumber: 'INV-202612-0001',
          currency,
          nationalCurrency: national,
        }),
        expect.stringContaining('VAT amount converted'),
      );
    },
  );

  it('logs nothing for an invoice in the national currency', () => {
    const log = logger();
    assertInvoiceRulesMet(input(), log);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
