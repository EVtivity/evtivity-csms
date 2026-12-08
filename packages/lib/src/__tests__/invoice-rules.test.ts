// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  defaultInvoiceColumn,
  newCustomInvoiceColumn,
} from '../invoice-template-document.js';
import type {
  InvoiceBlock,
  InvoiceTemplateDocument,
  SessionTableColumn,
} from '../invoice-template-document.js';
import {
  INVOICE_RULES_PROFILES,
  conditionApplies,
  invoiceRulesChecklist,
  invoiceRulesProblems,
  resolveInvoiceRulesProfile,
  smallInvoiceApplies,
} from '../invoice-rules/index.js';
import type {
  InvoiceFacts,
  InvoiceRuleItemKey,
  InvoiceRuleResult,
  InvoiceRulesProfile,
  InvoiceRulesProfileId,
  InvoiceTemplateFacts,
} from '../invoice-rules/index.js';

function copy(): InvoiceTemplateDocument {
  return structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
}

function profile(id: InvoiceRulesProfileId, country: string | null = null): InvoiceRulesProfile {
  return resolveInvoiceRulesProfile(id, country);
}

const BIG_EUR: InvoiceFacts = {
  kind: 'invoice',
  buyer: 'business',
  currency: 'EUR',
  totalCents: 100_000,
  zeroRateLine: false,
  reverseCharge: false,
  language: 'en',
};

function facts(overrides: Partial<InvoiceFacts> = {}): InvoiceFacts {
  return { ...BIG_EUR, ...overrides };
}

function result(
  results: InvoiceRuleResult[],
  key: InvoiceRuleItemKey,
): InvoiceRuleResult | undefined {
  return results.find((r) => r.key === key);
}

function hideBlocks(doc: InvoiceTemplateDocument, ...types: InvoiceBlock[]): void {
  doc.blocks = doc.blocks.map((b) => (types.includes(b.type) ? { ...b, visible: false } : b));
}

function hideSeller(doc: InvoiceTemplateDocument, ...fields: string[]): void {
  doc.sellerFields = doc.sellerFields.map((f) =>
    fields.includes(f.field) ? { ...f, visible: false } : f,
  );
}

function hideRecipient(doc: InvoiceTemplateDocument, ...fields: string[]): void {
  doc.recipientFields = doc.recipientFields.map((f) =>
    fields.includes(f.field) ? { ...f, visible: false } : f,
  );
}

function columns(doc: InvoiceTemplateDocument, ...keys: SessionTableColumn[]): void {
  doc.columns = keys.map(defaultInvoiceColumn);
}

describe('invoice rules profile resolution', () => {
  it.each([
    ['DE', 'de', 'EUR'],
    ['de', 'de', 'EUR'],
    ['GB', 'gb', 'GBP'],
    ['XI', 'gb', 'GBP'],
    ['AU', 'au', 'AUD'],
    ['CA', 'ca', 'CAD'],
    ['FR', 'eu', 'EUR'],
    ['AT', 'eu', 'EUR'],
    ['GR', 'eu', 'EUR'],
    ['EL', 'eu', 'EUR'],
    ['BG', 'eu', 'EUR'],
    ['PL', 'eu', 'PLN'],
    ['SE', 'eu', 'SEK'],
    ['US', 'general', null],
    ['CH', 'general', null],
    [null, 'general', null],
    ['Germany', 'de', 'EUR'],
    ['germany', 'de', 'EUR'],
    ['Deutschland', 'de', 'EUR'],
    ['France', 'eu', 'EUR'],
    ['Österreich', 'eu', 'EUR'],
    ['United Kingdom', 'gb', 'GBP'],
    ['Atlantis', 'general', null],
  ])('auto with country %s is %s (%s)', (country, id, currency) => {
    const resolved = resolveInvoiceRulesProfile('auto', country);
    expect(resolved.id).toBe(id);
    expect(resolved.nationalCurrency).toBe(currency);
  });

  it('takes a chosen profile over the country', () => {
    expect(resolveInvoiceRulesProfile('general', 'DE').id).toBe('general');
    expect(resolveInvoiceRulesProfile('de', 'US').id).toBe('de');
  });

  it('gives a chosen EU profile outside the EU the euro', () => {
    expect(resolveInvoiceRulesProfile('eu', 'US').nationalCurrency).toBe('EUR');
    expect(resolveInvoiceRulesProfile('eu', 'PL').nationalCurrency).toBe('PLN');
  });

  it('lists every profile id', () => {
    expect(INVOICE_RULES_PROFILES).toEqual(['eu', 'de', 'gb', 'au', 'ca', 'general']);
  });
});

describe('invoice rules conditions', () => {
  const eur100 = { currency: 'EUR', cents: 10_000 };

  it('always applies', () => {
    expect(conditionApplies({ kind: 'always' }, facts())).toBe(true);
    expect(conditionApplies({ kind: 'always' }, undefined)).toBe(true);
  });

  it('applies the full invoice above the limit, at reverse charge and in another currency', () => {
    const c = { kind: 'fullInvoice', limit: eur100 } as const;
    expect(conditionApplies(c, facts({ totalCents: 10_000 }))).toBe(false);
    expect(conditionApplies(c, facts({ totalCents: 10_001 }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: -10_001, kind: 'credit_note' }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: 5_000, reverseCharge: true }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: 5_000, currency: 'usd' }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: 5_000, currency: 'eur' }))).toBe(false);
    expect(conditionApplies(c, undefined)).toBe(true);
  });

  it('applies the UK full invoice to a small invoice with a 0 % line', () => {
    const c = {
      kind: 'fullInvoice',
      limit: { currency: 'GBP', cents: 25_000 },
      zeroRateNeedsFull: true,
    } as const;
    const small = facts({ currency: 'GBP', totalCents: 1_000 });
    expect(conditionApplies(c, small)).toBe(false);
    expect(conditionApplies(c, { ...small, zeroRateLine: true })).toBe(true);
  });

  it('applies the business full invoice only to business buyers', () => {
    const c = { kind: 'businessFullInvoice', limit: { currency: 'EUR', cents: 25_000 } } as const;
    expect(conditionApplies(c, facts({ totalCents: 25_001 }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: 25_000 }))).toBe(false);
    expect(conditionApplies(c, facts({ totalCents: 25_000, reverseCharge: true }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: 99_000, buyer: 'consumer' }))).toBe(false);
    expect(conditionApplies(c, undefined)).toBe(true);
  });

  it('applies the small invoice at most at the limit', () => {
    const c = { kind: 'smallInvoice', limit: { currency: 'EUR', cents: 25_000 } } as const;
    expect(conditionApplies(c, facts({ totalCents: 25_000 }))).toBe(true);
    expect(conditionApplies(c, facts({ totalCents: 25_001 }))).toBe(false);
    expect(conditionApplies(c, facts({ totalCents: 100, currency: 'USD' }))).toBe(false);
    expect(conditionApplies(c, undefined)).toBe(false);
  });

  it('applies at least from the limit', () => {
    const c = { kind: 'atLeast', limit: { currency: 'AUD', cents: 100_000 } } as const;
    expect(conditionApplies(c, facts({ currency: 'AUD', totalCents: 100_000 }))).toBe(true);
    expect(conditionApplies(c, facts({ currency: 'AUD', totalCents: 99_999 }))).toBe(false);
    expect(conditionApplies(c, facts({ currency: 'USD', totalCents: 1 }))).toBe(true);
    expect(conditionApplies(c, undefined)).toBe(true);
  });

  it('decides the fact conditions at issue only', () => {
    expect(conditionApplies({ kind: 'reverseCharge' }, undefined)).toBe('conditional');
    expect(conditionApplies({ kind: 'reverseCharge' }, facts({ reverseCharge: true }))).toBe(true);
    expect(conditionApplies({ kind: 'reverseCharge' }, facts())).toBe(false);
    expect(conditionApplies({ kind: 'zeroRateLine' }, facts({ zeroRateLine: true }))).toBe(true);
    expect(
      conditionApplies(
        { kind: 'zeroRateLine' },
        facts({ zeroRateLine: true, reverseCharge: true }),
      ),
    ).toBe(false);
    expect(conditionApplies({ kind: 'zeroRateLine' }, undefined)).toBe('conditional');
    expect(conditionApplies({ kind: 'zeroRateLine' }, facts({ zeroRateLine: true }))).toBe(true);
    expect(conditionApplies({ kind: 'zeroRateLine' }, facts())).toBe(false);
    const zeroAt = {
      kind: 'zeroRateLineAtLeast',
      limit: { currency: 'CAD', cents: 10_000 },
    } as const;
    expect(conditionApplies(zeroAt, undefined)).toBe('conditional');
    const cad = facts({ currency: 'CAD', zeroRateLine: true });
    expect(conditionApplies(zeroAt, { ...cad, totalCents: 10_000 })).toBe(true);
    expect(conditionApplies(zeroAt, { ...cad, totalCents: 9_999 })).toBe(false);
    const foreign = { kind: 'foreignCurrency' } as const;
    expect(conditionApplies(foreign, undefined)).toBe('conditional');
    expect(conditionApplies({ kind: 'creditNote' }, undefined)).toBe(true);
    expect(conditionApplies({ kind: 'creditNote' }, facts())).toBe(false);
    expect(conditionApplies({ kind: 'creditNote' }, facts({ kind: 'credit_note' }))).toBe(true);
  });
});

describe('invoice rules on the default documents', () => {
  it.each(INVOICE_RULES_PROFILES)('the default documents miss no refuse item of %s', (id) => {
    for (const doc of Object.values(DEFAULT_INVOICE_DOCUMENTS)) {
      const missing = invoiceRulesProblems(doc, profile(id));
      expect(missing.filter((m) => m.blocking)).toEqual([]);
      const issued = invoiceRulesProblems(
        doc,
        profile(id),
        facts({ currency: profile(id).nationalCurrency ?? 'USD' }),
      );
      expect(issued.filter((m) => m.blocking)).toEqual([]);
    }
  });

  it('warns on the default documents only for the General EVSE id and the AU heading', () => {
    const doc = DEFAULT_INVOICE_DOCUMENTS.classic;
    expect(invoiceRulesProblems(doc, profile('general')).map((m) => m.key)).toEqual(['evseId']);
    expect(invoiceRulesProblems(doc, profile('au')).map((m) => m.key)).toEqual(['taxInvoiceTitle']);
    for (const id of ['eu', 'de', 'gb', 'ca'] as const) {
      expect(invoiceRulesProblems(doc, profile(id))).toEqual([]);
    }
  });

  it('pins the item counts per profile', () => {
    const counts = Object.fromEntries(
      INVOICE_RULES_PROFILES.map((id) => {
        const items = profile(id).items;
        return [
          id,
          [
            items.filter((i) => i.severity === 'refuse').length,
            items.filter((i) => i.severity === 'warn').length,
          ],
        ];
      }),
    );
    expect(counts).toEqual({
      eu: [18, 2],
      de: [19, 2],
      gb: [16, 1],
      au: [9, 2],
      ca: [9, 0],
      general: [0, 6],
    });
  });

  it('gives every item a legal source', () => {
    for (const id of INVOICE_RULES_PROFILES) {
      for (const item of profile(id).items) expect(item.source.trim()).not.toBe('');
    }
  });

  it('never refuses in the General profile', () => {
    const doc = copy();
    hideBlocks(doc, 'sessionTable', 'taxSummary', 'totals');
    const missing = invoiceRulesProblems(doc, profile('general'), facts());
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.every((m) => m.severity === 'warn' && !m.blocking)).toBe(true);
  });
});

interface MissingCase {
  key: InvoiceRuleItemKey;
  mutate: (doc: InvoiceTemplateDocument) => void;
  facts?: Partial<InvoiceFacts>;
}

const noQuantity: MissingCase['mutate'] = (doc) => {
  columns(doc, 'description', 'unitPrice', 'taxRate', 'net');
  doc.description = { parts: ['place'], separator: ' · ' };
};

const CASES: Record<InvoiceRulesProfileId, MissingCase[]> = {
  eu: [
    { key: 'sellerAddress', mutate: (d) => hideSeller(d, 'address') },
    { key: 'sellerVatId', mutate: (d) => hideSeller(d, 'vatId') },
    { key: 'buyerAddress', mutate: (d) => hideRecipient(d, 'street') },
    { key: 'serviceType', mutate: (d) => (d.description = { parts: ['place'], separator: '' }) },
    { key: 'quantity', mutate: noQuantity },
    { key: 'unitPrice', mutate: (d) => columns(d, 'description', 'quantity', 'taxRate', 'net') },
    { key: 'netPerRate', mutate: (d) => hideBlocks(d, 'taxSummary') },
    {
      key: 'taxRate',
      mutate: (d) => {
        hideBlocks(d, 'taxSummary');
        columns(d, 'description', 'quantity', 'unitPrice', 'net');
      },
    },
    { key: 'taxAmount', mutate: (d) => hideBlocks(d, 'taxSummary', 'totals') },
    { key: 'grossTotal', mutate: (d) => hideBlocks(d, 'totals') },
    { key: 'exemptionNote', mutate: () => undefined, facts: { zeroRateLine: true } },
    { key: 'currency', mutate: () => undefined, facts: { currency: 'USD' } },
    { key: 'creditNoteReference', mutate: (d) => hideBlocks(d, 'creditNoteReference') },
  ],
  de: [
    { key: 'sellerAddress', mutate: (d) => hideSeller(d, 'address') },
    { key: 'sellerTaxId', mutate: (d) => hideSeller(d, 'vatId', 'taxNumber') },
    { key: 'buyerAddress', mutate: (d) => hideRecipient(d, 'postalCodeCity') },
    { key: 'serviceType', mutate: (d) => (d.description = { parts: ['place'], separator: '' }) },
    { key: 'quantity', mutate: noQuantity },
    { key: 'unitPrice', mutate: (d) => columns(d, 'description', 'quantity', 'taxRate', 'net') },
    { key: 'netPerRate', mutate: (d) => hideBlocks(d, 'taxSummary') },
    {
      key: 'taxRate',
      mutate: (d) => {
        hideBlocks(d, 'taxSummary');
        columns(d, 'description', 'quantity', 'unitPrice', 'net');
      },
    },
    { key: 'taxAmount', mutate: (d) => hideBlocks(d, 'taxSummary', 'totals') },
    {
      key: 'grossTotal',
      mutate: (d) => hideBlocks(d, 'totals'),
      facts: { totalCents: 20_000 },
    },
    { key: 'exemptionNote', mutate: () => undefined, facts: { zeroRateLine: true } },
    { key: 'currency', mutate: () => undefined, facts: { currency: 'USD' } },
    { key: 'creditNoteReference', mutate: (d) => hideBlocks(d, 'creditNoteReference') },
  ],
  gb: [
    { key: 'sellerAddress', mutate: (d) => hideSeller(d, 'address') },
    { key: 'sellerVatId', mutate: (d) => hideSeller(d, 'vatId') },
    { key: 'buyerAddress', mutate: (d) => hideRecipient(d, 'street') },
    { key: 'serviceType', mutate: (d) => (d.description = { parts: ['place'], separator: '' }) },
    { key: 'quantity', mutate: noQuantity },
    { key: 'unitPrice', mutate: (d) => columns(d, 'description', 'quantity', 'taxRate', 'net') },
    {
      key: 'netPerLine',
      mutate: (d) => columns(d, 'description', 'quantity', 'unitPrice', 'taxRate'),
    },
    {
      key: 'taxRate',
      mutate: (d) => {
        hideBlocks(d, 'taxSummary');
        columns(d, 'description', 'quantity', 'unitPrice', 'net');
      },
    },
    { key: 'taxAmount', mutate: (d) => hideBlocks(d, 'taxSummary', 'totals') },
    {
      key: 'grossTotal',
      mutate: (d) => hideBlocks(d, 'totals'),
      facts: { currency: 'GBP', totalCents: 20_000 },
    },
    { key: 'currency', mutate: () => undefined, facts: { currency: 'EUR' } },
  ],
  au: [
    { key: 'sellerTaxId', mutate: (d) => hideSeller(d, 'vatId', 'taxNumber') },
    { key: 'serviceType', mutate: (d) => (d.description = { parts: ['place'], separator: '' }) },
    { key: 'quantity', mutate: noQuantity },
    { key: 'grossTotal', mutate: (d) => hideBlocks(d, 'totals') },
    {
      key: 'taxStatusPerLine',
      mutate: (d) => columns(d, 'description', 'quantity', 'unitPrice', 'net'),
      facts: { currency: 'AUD', zeroRateLine: true },
    },
    { key: 'taxAmount', mutate: (d) => hideBlocks(d, 'taxSummary', 'totals') },
    { key: 'taxInvoiceTitle', mutate: () => undefined },
    { key: 'currency', mutate: () => undefined, facts: { currency: 'USD' } },
  ],
  ca: [
    { key: 'grossTotal', mutate: (d) => hideBlocks(d, 'totals') },
    { key: 'sellerTaxId', mutate: (d) => hideSeller(d, 'vatId', 'taxNumber') },
    { key: 'taxAmount', mutate: (d) => hideBlocks(d, 'taxSummary', 'totals') },
    {
      key: 'taxStatusPerLine',
      mutate: (d) => columns(d, 'description', 'quantity', 'unitPrice', 'net'),
      facts: { currency: 'CAD', zeroRateLine: true },
    },
    { key: 'serviceType', mutate: (d) => (d.description = { parts: ['place'], separator: '' }) },
    { key: 'paymentTerms', mutate: (d) => hideBlocks(d, 'paymentDetails') },
  ],
  general: [
    {
      key: 'businessLocation',
      mutate: (d) => (d.description = { parts: ['summary'], separator: '' }),
    },
    { key: 'quantity', mutate: noQuantity },
    { key: 'unitPrice', mutate: (d) => columns(d, 'description', 'quantity', 'taxRate', 'net') },
    { key: 'evseId', mutate: () => undefined },
    { key: 'grossTotal', mutate: (d) => hideBlocks(d, 'totals') },
  ],
};

describe.each(INVOICE_RULES_PROFILES)('profile %s items', (id) => {
  it.each(CASES[id].map((c) => [c.key, c] as const))('reports %s missing', (key, c) => {
    const doc = copy();
    c.mutate(doc);
    const resolved = profile(id);
    const item = resolved.items.find((i) => i.key === key);
    expect(item).toBeDefined();
    const withFacts = c.facts != null;
    const found = result(
      invoiceRulesProblems(doc, resolved, withFacts ? facts(c.facts) : undefined),
      key,
    );
    expect(found?.status).toBe('missing');
    expect(found?.severity).toBe(item?.severity);
    expect(found?.source).toBe(item?.source);
    expect(found?.blocking).toBe(item?.severity === 'refuse');
    // The untouched default document shows it under the same facts, unless only the facts miss it.
    const fromDefault = result(
      invoiceRulesProblems(copy(), resolved, withFacts ? facts(c.facts) : undefined),
      key,
    );
    if (c.mutate.toString() !== (() => undefined).toString()) expect(fromDefault).toBeUndefined();
  });
});

describe('reverse charge items', () => {
  it.each(['eu', 'de', 'gb'] as const)(
    '%s: the note and both VAT IDs print on a reverse charge invoice even when hidden',
    (id) => {
      const doc = copy();
      hideSeller(doc, 'vatId');
      hideRecipient(doc, 'taxId');
      const problems = invoiceRulesProblems(doc, profile(id), facts({ reverseCharge: true }));
      for (const key of ['sellerVatId', 'buyerTaxId', 'reverseChargeNote'] as const) {
        expect(result(problems, key)).toBeUndefined();
      }
      const list = invoiceRulesChecklist(doc, profile(id), facts({ reverseCharge: true }));
      expect(result(list, 'reverseChargeNote')?.status).toBe('shown');
    },
  );

  it('never applies the small invoice profile under reverse charge', () => {
    const doc = copy();
    doc.smallInvoiceProfile = true;
    const small = { kind: 'invoice', currency: 'EUR', totalCents: 10_000 };
    expect(smallInvoiceApplies(doc, small)).toBe(true);
    expect(smallInvoiceApplies(doc, { ...small, reverseCharge: true })).toBe(false);
  });
});

describe('invoice rules checklist', () => {
  it('lists every item of the profile with its status', () => {
    const list = invoiceRulesChecklist(DEFAULT_INVOICE_DOCUMENTS.classic, profile('eu'));
    expect(list.map((r) => r.key)).toEqual(profile('eu').items.map((i) => i.key));
    expect(result(list, 'sellerName')?.status).toBe('shown');
    expect(result(list, 'reverseChargeNote')?.status).toBe('conditional');
    expect(result(list, 'exemptionNote')?.status).toBe('conditional');
    expect(result(list, 'currency')?.status).toBe('conditional');
  });

  it('marks an item outside its condition as not required', () => {
    const list = invoiceRulesChecklist(
      DEFAULT_INVOICE_DOCUMENTS.classic,
      profile('eu'),
      facts({ totalCents: 5_000 }),
    );
    expect(result(list, 'buyerAddress')?.status).toBe('notRequired');
    expect(result(list, 'creditNoteReference')?.status).toBe('notRequired');
  });

  it('warns at save on a conditional item the template cannot show', () => {
    const doc = copy();
    columns(doc, 'description', 'quantity', 'unitPrice', 'net');
    const missing = result(invoiceRulesProblems(doc, profile('ca')), 'taxStatusPerLine');
    expect(missing?.status).toBe('missing');
    expect(missing?.blocking).toBe(false);
  });

  it('counts the exemption note as shown at issue when the note has text', () => {
    const doc = copy();
    doc.texts.en.zeroRateNote = 'Exempt';
    const list = invoiceRulesChecklist(doc, profile('eu'), facts({ zeroRateLine: true }));
    expect(result(list, 'exemptionNote')?.status).toBe('shown');
    const de = invoiceRulesChecklist(
      doc,
      profile('eu'),
      facts({ zeroRateLine: true, language: 'de' }),
    );
    expect(result(de, 'exemptionNote')?.status).toBe('missing');
  });

  it('takes the exemption note for the AU and CA tax status per line', () => {
    const doc = copy();
    columns(doc, 'description', 'quantity', 'unitPrice', 'net');
    doc.texts.en.zeroRateNote = 'GST-free';
    const list = invoiceRulesChecklist(
      doc,
      profile('au'),
      facts({ currency: 'AUD', zeroRateLine: true }),
    );
    expect(result(list, 'taxStatusPerLine')?.status).toBe('shown');
  });

  it('counts columns and description parts only while the line table shows', () => {
    const doc = copy();
    hideBlocks(doc, 'sessionTable');
    const missing = invoiceRulesProblems(doc, profile('eu')).map((m) => m.key);
    expect(missing).toEqual(expect.arrayContaining(['serviceType', 'quantity', 'unitPrice']));
  });

  it('counts seller fields in the footer and the letterhead flag', () => {
    const doc = copy();
    doc.sellerFields = doc.sellerFields.map((f) =>
      f.field === 'vatId' ? { ...f, placement: 'footer' } : f,
    );
    expect(result(invoiceRulesProblems(doc, profile('eu')), 'sellerVatId')).toBeUndefined();
    hideSeller(doc, 'vatId', 'taxNumber', 'address');
    expect(result(invoiceRulesProblems(doc, profile('eu')), 'sellerVatId')).toBeDefined();
    doc.letterheadCarriesSellerDetails = true;
    expect(invoiceRulesProblems(doc, profile('eu'))).toEqual([]);
  });

  it('counts the DIN sender line as the seller address', () => {
    const doc = copy();
    hideSeller(doc, 'address');
    doc.addressPreset = 'din5008A';
    expect(result(invoiceRulesProblems(doc, profile('eu')), 'sellerAddress')).toBeUndefined();
  });

  it('counts the custom column text variables', () => {
    const doc = copy();
    doc.columns = [...doc.columns, { ...newCustomInvoiceColumn(), text: 'EVSE {{evse}}' }];
    expect(result(invoiceRulesProblems(doc, profile('general')), 'evseId')).toBeUndefined();
    const parts = copy();
    parts.description = { parts: ['summary', 'place', 'evse'], separator: ' · ' };
    expect(result(invoiceRulesProblems(parts, profile('general')), 'evseId')).toBeUndefined();
    const column = copy();
    columns(column, 'description', 'evse', 'quantity', 'unitPrice', 'net');
    expect(result(invoiceRulesProblems(column, profile('general')), 'evseId')).toBeUndefined();
  });

  it('counts the variables of every custom column, not only the first', () => {
    const doc = copy();
    doc.columns = [
      ...doc.columns,
      { ...newCustomInvoiceColumn(), text: '{{transactionId}}' },
      { ...newCustomInvoiceColumn('custom3'), text: 'EVSE {{evse}}' },
    ];
    expect(result(invoiceRulesProblems(doc, profile('general')), 'evseId')).toBeUndefined();
    const without = copy();
    without.columns = [...without.columns, { ...newCustomInvoiceColumn('custom3'), text: 'x' }];
    expect(result(invoiceRulesProblems(without, profile('general')), 'evseId')).toBeDefined();
  });

  it('takes energy columns and parts as the quantity', () => {
    for (const mutate of [
      (d: InvoiceTemplateDocument) => columns(d, 'description', 'energyKwh', 'unitPrice', 'net'),
      (d: InvoiceTemplateDocument) => {
        noQuantity(d);
        d.description = { parts: ['place', 'energy'], separator: '' };
      },
      (d: InvoiceTemplateDocument) => {
        noQuantity(d);
        d.columns = [...d.columns, { ...newCustomInvoiceColumn(), text: '{{energyKwh}} kWh' }];
      },
    ]) {
      const doc = copy();
      mutate(doc);
      expect(result(invoiceRulesProblems(doc, profile('eu')), 'quantity')).toBeUndefined();
    }
  });

  it('takes the price per kWh as the unit price', () => {
    const doc = copy();
    columns(doc, 'description', 'quantity', 'pricePerKwh', 'taxRate', 'net');
    expect(result(invoiceRulesProblems(doc, profile('eu')), 'unitPrice')).toBeUndefined();
  });

  it('accepts a tax invoice heading for Australia', () => {
    const doc = copy();
    doc.labels.en.title = 'TAX INVOICE';
    expect(invoiceRulesProblems(doc, profile('au'))).toEqual([]);
  });

  it('binds the German list to business buyers only', () => {
    const doc = copy();
    hideRecipient(doc, 'street');
    const consumer = facts({ buyer: 'consumer', totalCents: 90_000 });
    expect(
      result(invoiceRulesProblems(doc, profile('de'), consumer), 'buyerAddress'),
    ).toBeUndefined();
    expect(
      result(invoiceRulesProblems(doc, profile('de'), facts()), 'buyerAddress')?.blocking,
    ).toBe(true);
  });

  it('needs the UK full invoice for a small invoice with a 0 % line', () => {
    const doc = copy();
    hideRecipient(doc, 'street');
    const gbp = facts({ currency: 'GBP', totalCents: 10_000 });
    expect(result(invoiceRulesProblems(doc, profile('gb'), gbp), 'buyerAddress')).toBeUndefined();
    const zero = { ...gbp, zeroRateLine: true };
    expect(result(invoiceRulesProblems(doc, profile('gb'), zero), 'buyerAddress')?.blocking).toBe(
      true,
    );
  });

  it('applies the small invoice profile at issue', () => {
    const doc = copy();
    doc.smallInvoiceProfile = true;
    const small = facts({ totalCents: 20_000, buyer: 'consumer' });
    expect(smallInvoiceApplies(doc, small)).toBe(true);
    expect(smallInvoiceApplies(doc, { ...small, kind: 'credit_note' })).toBe(false);
    expect(smallInvoiceApplies(doc, { ...small, currency: 'GBP' })).toBe(false);
    expect(smallInvoiceApplies(doc, { ...small, totalCents: 25_001 })).toBe(false);
    expect(smallInvoiceApplies({ ...doc, smallInvoiceProfile: false }, small)).toBe(false);
    // The EU base needs the buyer above EUR 100: a 200 EUR invoice without the recipient misses it.
    const eu = invoiceRulesProblems(doc, profile('eu'), small).map((m) => m.key);
    expect(eu).toEqual(expect.arrayContaining(['buyerName', 'buyerAddress', 'sellerVatId']));
    // Germany allows it up to EUR 250.
    expect(invoiceRulesProblems(doc, profile('de'), small)).toEqual([]);
  });
});

describe('invoice rules at a template save', () => {
  const ZERO_EUR: InvoiceTemplateFacts = { zeroRateTariffActive: true, currency: 'EUR' };
  const NO_ZERO_EUR: InvoiceTemplateFacts = { zeroRateTariffActive: false, currency: 'EUR' };
  const notes = (doc: InvoiceTemplateDocument, text: string): void => {
    for (const language of ['en', 'de', 'es', 'zh', 'zh-TW'] as const) {
      doc.texts[language].zeroRateNote = text;
    }
  };

  it.each(['eu', 'de'] as const)(
    'refuses an empty exemption note under %s while a zero rate tariff is active',
    (id) => {
      const missing = result(
        invoiceRulesProblems(copy(), profile(id), undefined, ZERO_EUR),
        'exemptionNote',
      );
      expect(missing?.status).toBe('missing');
      expect(missing?.blocking).toBe(true);
    },
  );

  it('needs the exemption note in every invoice language', () => {
    const doc = copy();
    notes(doc, 'Exempt');
    doc.texts['zh-TW'].zeroRateNote = ' ';
    expect(
      result(invoiceRulesProblems(doc, profile('eu'), undefined, ZERO_EUR), 'exemptionNote')
        ?.blocking,
    ).toBe(true);
    doc.texts['zh-TW'].zeroRateNote = 'Exempt';
    const shown = invoiceRulesChecklist(doc, profile('eu'), undefined, ZERO_EUR);
    expect(result(shown, 'exemptionNote')?.status).toBe('shown');
  });

  it('leaves the exemption note to the issue while no 0 % tariff is active', () => {
    const list = invoiceRulesChecklist(copy(), profile('de'), undefined, NO_ZERO_EUR);
    expect(result(list, 'exemptionNote')?.status).toBe('conditional');
    expect(result(list, 'exemptionNote')?.blocking).toBe(false);
  });

  it.each([
    ['eu', 'USD'],
    ['de', 'USD'],
    ['gb', 'EUR'],
  ] as const)('warns, never refuses, when %s bills in %s', (id, currency) => {
    const item = result(
      invoiceRulesProblems(copy(), profile(id), undefined, { ...NO_ZERO_EUR, currency }),
      'currency',
    );
    expect(item?.status).toBe('missing');
    expect(item?.severity).toBe('warn');
    expect(item?.blocking).toBe(false);
  });

  it('shows the currency when the company bills in the national currency', () => {
    const eu = invoiceRulesChecklist(copy(), profile('eu'), undefined, NO_ZERO_EUR);
    expect(result(eu, 'currency')?.status).toBe('shown');
    const gb = invoiceRulesChecklist(copy(), profile('gb'), undefined, {
      ...NO_ZERO_EUR,
      currency: 'GBP',
    });
    expect(result(gb, 'currency')?.status).toBe('shown');
  });

  it('decides by the invoice facts when an invoice is given', () => {
    const list = invoiceRulesChecklist(
      copy(),
      profile('eu'),
      facts({ zeroRateLine: false }),
      ZERO_EUR,
    );
    expect(result(list, 'exemptionNote')?.status).toBe('notRequired');
  });
});

describe('the currency item never refuses an issue', () => {
  it.each(['eu', 'de', 'gb', 'au'] as const)('%s', (id) => {
    const item = result(
      invoiceRulesProblems(copy(), profile(id), facts({ currency: 'JPY' })),
      'currency',
    );
    expect(item?.status).toBe('missing');
    expect(item?.blocking).toBe(false);
  });
});
