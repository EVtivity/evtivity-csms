// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildInvoiceSnapshot,
  einvoiceNotApplicable,
  invoiceLanguageAtIssue,
  logoDataUri,
  logoSourceFromSetting,
  readSnapshotSourcesFromSettings,
  storedSnapshotFromRow,
  SNAPSHOT_SETTING_KEYS,
  widenServicePeriod,
} from '../invoice-snapshot.js';
import { INVOICE_TABLE_LAYOUT } from '@evtivity/lib/invoice-table-layout';
import { billToFromDriver } from '../invoice-bill-to.js';
import { GOLDEN_SETTINGS } from './fixtures/invoice-golden/cases.js';

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const DRIVER = {
  id: 'drv_1',
  firstName: 'Jana',
  lastName: 'Weber',
  email: 'jana@example.com',
  language: 'de',
  billingName: null,
  billingStreet: 'Lindenweg 4',
  billingCity: 'Potsdam',
  billingState: null,
  billingZip: '14467',
  billingCountry: 'DE',
};

function ctx(overrides: Partial<Parameters<typeof buildInvoiceSnapshot>[1]> = {}) {
  return {
    language: 'de' as const,
    numberFormat: 'language' as const,
    billTo: billToFromDriver(DRIVER),
    servicePeriod: { start: '2026-05-03T08:00:00.000Z', end: '2026-05-28T18:30:00.000Z' },
    statusAtIssue: 'issued' as const,
    paymentTermsDays: 14,
    templateRevisionId: 'ivr_000000000001',
    ...overrides,
  };
}

describe('invoice snapshot', () => {
  it('a driver invoice: seller, bank, footer, logo hash, the driver language and billing fields', () => {
    const settings = { ...GOLDEN_SETTINGS, 'pdf.logo': `data:image/png;base64,${PNG_B64}` };
    const sources = readSnapshotSourcesFromSettings(settings);
    const snapshot = buildInvoiceSnapshot(sources, ctx());
    expect(snapshot.seller).toEqual({
      name: 'Acme Charging GmbH',
      street: 'Hauptstrasse 1',
      zip: '10115',
      city: 'Berlin',
      state: null,
      country: 'DE',
      vatId: 'DE123456789',
      vatIdLabel: null,
      taxNumber: '12/345/67890',
      taxNumberLabel: null,
      registrationNumber: 'HRB 12345',
      email: 'billing@acme.example',
      phone: '+49 30 1234567',
    });
    expect(snapshot.payment).toEqual({
      accountHolder: 'Acme Charging GmbH',
      iban: 'DE89370400440532013000',
      bic: 'COBADEFFXXX',
      bankName: 'Commerzbank',
      epcQrEnabled: true,
      qrFallback: '',
      paymentTermsDays: 14,
    });
    expect(snapshot.language).toBe('de');
    expect(snapshot.billTo).toEqual({
      name: 'Jana Weber',
      street: 'Lindenweg 4',
      city: 'Potsdam',
      state: null,
      zip: '14467',
      country: 'DE',
      taxId: null,
      email: 'jana@example.com',
    });
    const sha = createHash('sha256').update(Buffer.from(PNG_B64, 'base64')).digest('hex');
    expect(snapshot.branding).toEqual({ footer: 'www.acme.example', logoSha256: sha });
    expect(sources.logo?.sha256).toBe(sha);
    expect(snapshot.templateRevisionId).toBe('ivr_000000000001');
    expect(snapshot.schemaVersion).toBe(1);
  });

  it('snapshots the company tax labels with the values, trimmed, empty as null', () => {
    const sources = readSnapshotSourcesFromSettings({
      ...GOLDEN_SETTINGS,
      'company.vatIdLabel': ' USt-IdNr. ',
      'company.taxNumberLabel': '',
    });
    const snapshot = buildInvoiceSnapshot(sources, ctx());
    expect(snapshot.seller.vatIdLabel).toBe('USt-IdNr.');
    expect(snapshot.seller.taxNumberLabel).toBeNull();
    // The snapshot is a copy: a later settings change does not reach it.
    sources.seller.vatIdLabel = 'VAT';
    expect(snapshot.seller.vatIdLabel).toBe('USt-IdNr.');
  });

  it('a fleet invoice keeps the stored bill-to and language', () => {
    const billTo = {
      name: 'Northwind GmbH',
      street: 'Hafenstr. 1',
      city: 'Hamburg',
      state: null,
      zip: '20457',
      country: 'DE',
      taxId: 'DE987654321',
    };
    const snapshot = buildInvoiceSnapshot(
      readSnapshotSourcesFromSettings(GOLDEN_SETTINGS),
      ctx({ billTo, language: 'en' }),
    );
    expect(snapshot.billTo).toEqual(billTo);
    expect(snapshot.language).toBe('en');
  });

  it('a member invoice bills the driver: billing name first, else the full name', () => {
    expect(billToFromDriver({ ...DRIVER, billingName: 'Weber IT' }).name).toBe('Weber IT');
    expect(billToFromDriver({ ...DRIVER, firstName: '', lastName: '' }).name).toBe(
      'jana@example.com',
    );
  });

  it('a credit note: status issued and payment terms 0', () => {
    const snapshot = buildInvoiceSnapshot(
      readSnapshotSourcesFromSettings(GOLDEN_SETTINGS),
      ctx({ paymentTermsDays: 0 }),
    );
    expect(snapshot.statusAtIssue).toBe('issued');
    expect(snapshot.payment.paymentTermsDays).toBe(0);
  });

  it('an empty seller is EVtivity, an unset logo is null and a missing footer row the default', () => {
    const sources = readSnapshotSourcesFromSettings({});
    expect(sources.seller.name).toBe('EVtivity');
    expect(sources.seller.vatId).toBeNull();
    expect(sources.seller.vatIdLabel).toBeNull();
    expect(sources.seller.taxNumberLabel).toBeNull();
    expect(sources.logo).toBeNull();
    expect(sources.footer).toBe('www.evtivity.com');
    expect(readSnapshotSourcesFromSettings({ 'pdf.footer': '' }).footer).toBe('');
    expect(buildInvoiceSnapshot(sources, ctx()).branding.logoSha256).toBeNull();
  });

  it('takes the number format from the template revision', () => {
    const snapshot = buildInvoiceSnapshot(
      readSnapshotSourcesFromSettings(GOLDEN_SETTINGS),
      ctx({ numberFormat: 'apostropheDot' }),
    );
    expect(snapshot.numberFormat).toBe('apostropheDot');
  });

  it('names the current table layout, and none for an invoice issued before layouts were named', () => {
    const issued = buildInvoiceSnapshot(readSnapshotSourcesFromSettings({}), ctx());
    expect(issued.tableLayout).toBe(INVOICE_TABLE_LAYOUT);
    const row = (tableLayout: number | null) =>
      storedSnapshotFromRow({
        ...issued,
        tableLayout,
      } as unknown as Parameters<typeof storedSnapshotFromRow>[0]);
    expect(row(null).tableLayout).toBeNull();
    expect(row(2).tableLayout).toBe(2);
  });

  it('normalizes the payment QR fallback and drops an invalid one', () => {
    expect(
      readSnapshotSourcesFromSettings({
        'invoice.paymentQrFallback': ' https://pay.example/{invoiceNumber} ',
      }).payment.qrFallback,
    ).toBe('https://pay.example/{invoiceNumber}');
    expect(
      readSnapshotSourcesFromSettings({ 'invoice.paymentQrFallback': 'http://x' }).payment
        .qrFallback,
    ).toBe('');
  });

  it('reads the default e-invoice format in the issue transaction, none when unset (ED-1)', () => {
    expect(
      readSnapshotSourcesFromSettings({ 'invoice.einvoiceDefaultFormat': 'xrechnung_ubl' })
        .einvoiceDefaultFormat,
    ).toBe('xrechnung_ubl');
    expect(
      readSnapshotSourcesFromSettings({ 'invoice.einvoiceDefaultFormat': '' })
        .einvoiceDefaultFormat,
    ).toBeNull();
    expect(readSnapshotSourcesFromSettings({}).einvoiceDefaultFormat).toBeNull();
    expect(SNAPSHOT_SETTING_KEYS).toContain('invoice.einvoiceDefaultFormat');
  });

  it('applies the default unless the invoice cannot carry it by its nature', () => {
    const endpoint = { scheme: '0208', id: '0123456749' };
    // A driver or member invoice needs a known buyer country.
    expect(
      einvoiceNotApplicable('zugferd', { consumer: true, country: null, endpoint: null }),
    ).toBe('buyer_country');
    expect(
      einvoiceNotApplicable('zugferd', { consumer: true, country: 'Atlantis', endpoint: null }),
    ).toBe('buyer_country');
    expect(
      einvoiceNotApplicable('zugferd', { consumer: true, country: 'Germany', endpoint: null }),
    ).toBeNull();
    // A fleet invoice without a country should get the file: it fails visibly instead.
    expect(
      einvoiceNotApplicable('xrechnung_cii', { consumer: false, country: null, endpoint: null }),
    ).toBeNull();
    // A network format needs the buyer's registered endpoint.
    expect(
      einvoiceNotApplicable('peppol_bis', { consumer: false, country: 'BE', endpoint: null }),
    ).toBe('buyer_endpoint');
    expect(
      einvoiceNotApplicable('pint_sg', { consumer: true, country: 'SG', endpoint: null }),
    ).toBe('buyer_endpoint');
    expect(einvoiceNotApplicable('peppol_bis', { consumer: false, country: 'BE', endpoint })).toBe(
      null,
    );
  });

  it('decodes base64 and percent-encoded logos and rebuilds the data URI', () => {
    const png = logoSourceFromSetting(`data:image/png;base64,${PNG_B64}`);
    expect(png?.contentType).toBe('image/png');
    expect(logoDataUri(png!)).toBe(`data:image/png;base64,${PNG_B64}`);
    const svg = logoSourceFromSetting(`data:image/svg+xml,${encodeURIComponent('<svg/>')}`);
    expect(svg?.bytes.toString('utf8')).toBe('<svg/>');
    expect(logoSourceFromSetting('https://example.com/logo.png')).toBeNull();
    expect(logoSourceFromSetting('')).toBeNull();
  });

  it('prints in the language when the PDF can render it, else English', () => {
    expect(invoiceLanguageAtIssue('de')).toBe('de');
    expect(invoiceLanguageAtIssue('ko')).toBe('en');
    expect(invoiceLanguageAtIssue(null)).toBe('en');
  });

  it('widens the service period by the fee charge dates', () => {
    const period = { start: '2026-05-03T08:00:00.000Z', end: '2026-05-28T18:30:00.000Z' };
    expect(widenServicePeriod(period, [new Date('2026-05-30T00:00:00Z')])).toEqual({
      start: period.start,
      end: '2026-05-30T00:00:00.000Z',
    });
    expect(widenServicePeriod(null, [])).toBeNull();
    expect(widenServicePeriod(null, [new Date('invalid')])).toBeNull();
  });
});

describe('render only from the snapshot (guard)', () => {
  it('the renderer modules read no settings and call no live settings reader', () => {
    for (const file of [
      'invoice-pdf.service.ts',
      'invoice-layout-renderer.ts',
      'invoice-render.ts',
      'invoice-pdf-store.ts',
    ]) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(
        /loadInvoiceSeller|loadPdfBranding|getInvoicePaymentSettings/,
      );
      expect(source, file).not.toMatch(/FROM settings|\.from\(settings\)/);
      expect(source, file).not.toMatch(
        /import \{[^}]*\bsettings\b[^}]*\} from '@evtivity\/database'/,
      );
    }
  });
});
