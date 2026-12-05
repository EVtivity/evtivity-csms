// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { toIso3166Alpha2 } from './country.js';

/**
 * E-invoicing per country: which structured format the law asks for, from when,
 * for which buyers, how it may be delivered, and whether this release can make
 * the file. Legal data with its sources; mandate dates move often, so every row
 * carries the date it was last checked. Browser-safe.
 */

/**
 * The e-invoice files this release makes: ZUGFeRD and XRechnung (EN 16931),
 * Peppol BIS Billing 3.0 (EN 16931 UBL), and PINT A-NZ, PINT SG and JP PINT.
 */
export const EINVOICE_FORMATS = [
  'zugferd',
  'xrechnung_cii',
  'xrechnung_ubl',
  'peppol_bis',
  'pint_anz',
  'pint_sg',
  'jp_pint',
] as const;
export type EInvoiceFormat = (typeof EINVOICE_FORMATS)[number];

/**
 * The formats a Peppol network delivers: they name the seller and the buyer by a
 * registered endpoint id (EAS scheme), never by an email address.
 */
export const EINVOICE_NETWORK_FORMATS: ReadonlySet<EInvoiceFormat> = new Set([
  'peppol_bis',
  'pint_anz',
  'pint_sg',
  'jp_pint',
]);

/** A customer's e-invoice choice: `auto` lets the country rules decide. */
export const EINVOICE_FORMAT_CHOICES = ['auto', ...EINVOICE_FORMATS] as const;
export type EInvoiceFormatChoice = (typeof EINVOICE_FORMAT_CHOICES)[number];

/** Every format a country names, including those a later release adds. */
export type EInvoiceModule =
  | EInvoiceFormat
  | 'en16931_ubl'
  | 'en16931_cii'
  | 'pint_ae'
  | 'national'
  | 'pdf';

export type EInvoiceBuyerScope = 'b2b' | 'b2g' | 'b2c';

/** How the law lets the file reach the buyer. */
export type EInvoiceDelivery = 'email_download' | 'network_only' | 'platform_only';

/**
 * What this release does: `yes` the file by email or download is enough;
 * `file_only` the file is made but a network or platform must deliver it, which
 * is the operator's own provider; `later` no module or a platform connection is needed.
 */
export type EInvoiceV1Support = 'yes' | 'file_only' | 'later';

/** A domestic supplier obligation this release decides on. */
export interface EInvoiceMandate {
  scope: 'b2b_domestic';
  /** First day of the obligation (local date in `timeZone`). */
  from: string;
  timeZone: string;
  /** Invoices up to this gross amount are exempt (Germany § 33 UStDV). */
  smallInvoiceLimit?: { currency: string; grossCents: number };
}

export interface EInvoiceCountryRow {
  id: string;
  /** ISO 3166-1 alpha-2 codes the row covers (Greece also EL); empty for a group. */
  countries: readonly string[];
  name: string;
  modules: readonly EInvoiceModule[];
  buyerScope: readonly EInvoiceBuyerScope[];
  /** The start of the obligation as the law states it. */
  start: string;
  delivery: EInvoiceDelivery;
  v1Support: EInvoiceV1Support;
  /** A limit of the support, for example the date a network becomes mandatory. */
  v1Note?: string;
  mandate: EInvoiceMandate | null;
  sources: readonly string[];
  reviewedAt: string;
}

const REVIEWED = '2026-12-04';

function row(
  id: string,
  countries: readonly string[],
  name: string,
  rest: Omit<EInvoiceCountryRow, 'id' | 'countries' | 'name' | 'reviewedAt'>,
): EInvoiceCountryRow {
  return { id, countries, name, ...rest, reviewedAt: REVIEWED };
}

const EU_FACTSHEETS = 'European Commission, eInvoicing Country Factsheets (Oct 2026)';

export const EINVOICE_COUNTRY_ROWS: readonly EInvoiceCountryRow[] = [
  row('DE', ['DE'], 'Germany', {
    modules: ['zugferd', 'xrechnung_cii', 'xrechnung_ubl'],
    buyerScope: ['b2b'],
    start:
      '2027-01-01 (prior-year turnover above EUR 800,000), 2028-01-01 all; receiving since 2025-01-01',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: {
      scope: 'b2b_domestic',
      from: '2027-01-01',
      timeZone: 'Europe/Berlin',
      smallInvoiceLimit: { currency: 'EUR', grossCents: 25_000 },
    },
    sources: [
      '§ 14 Abs. 1, 2 UStG',
      '§ 27 Abs. 38 UStG',
      '§ 33 UStDV',
      'BMF III C 2 - S 7287-a/00019/007/243 (15 Oct 2025)',
      'BMF III C 5 - S 7287-a/00019/021/017 (15 Oct 2026)',
    ],
  }),
  row('DE-B2G', ['DE'], 'Germany, public buyers', {
    modules: ['xrechnung_cii', 'xrechnung_ubl'],
    buyerScope: ['b2g'],
    start: 'in force (ERechV, 27 Nov 2020)',
    delivery: 'platform_only',
    v1Support: 'file_only',
    v1Note: 'ZRE or OZG-RE portal or Peppol, with the Leitweg-ID as buyer reference',
    mandate: null,
    sources: ['E-Rechnungsverordnung (ERechV)', 'BMF 15 Oct 2026, Rn. 24, 25'],
  }),
  row('FR', ['FR'], 'France', {
    modules: ['zugferd', 'en16931_ubl', 'en16931_cii'],
    buyerScope: ['b2b'],
    start: '2026-09-01 large and mid-size companies, 2027-09-01 SME and micro',
    delivery: 'platform_only',
    v1Support: 'file_only',
    v1Note: 'Factur-X through the customer’s plateforme agréée',
    mandate: { scope: 'b2b_domestic', from: '2026-09-01', timeZone: 'Europe/Paris' },
    sources: [
      'Art. 289 bis, 290 CGI',
      'Décret 2026-677',
      'DGFiP specifications v3.2 (30 Apr 2026)',
    ],
  }),
  row('FR-EREPORTING', ['FR'], 'France e-reporting', {
    modules: ['national'],
    buyerScope: ['b2c'],
    start: '2026-09-01 / 2027-09-01',
    delivery: 'platform_only',
    v1Support: 'later',
    v1Note: 'Aggregated B2C and international data through a plateforme agréée',
    mandate: null,
    sources: ['Art. 290 CGI', 'DGFiP, e-reporting guide'],
  }),
  row('BE', ['BE'], 'Belgium', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b'],
    start: '2026-01-01',
    delivery: 'network_only',
    v1Support: 'file_only',
    v1Note: 'Peppol BIS file; delivery through the customer’s Peppol access point',
    mandate: { scope: 'b2b_domestic', from: '2026-01-01', timeZone: 'Europe/Brussels' },
    sources: ['SPF BOSA, questions générales B2B'],
  }),
  row('AT', ['AT'], 'Austria', {
    modules: ['peppol_bis', 'zugferd'],
    buyerScope: ['b2g'],
    start: 'in force (B2G)',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Public buyers: e-Rechnung.gv.at or Peppol',
    mandate: null,
    sources: [EU_FACTSHEETS, 'USP, E-Rechnung an die öffentliche Verwaltung'],
  }),
  row('BG', ['BG'], 'Bulgaria', {
    modules: ['en16931_ubl'],
    buyerScope: [],
    start: 'none (bill: B2B 2028-07-01)',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: [EU_FACTSHEETS],
  }),
  row('HR', ['HR'], 'Croatia', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: '2026-01-01',
    delivery: 'network_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2026-01-01', timeZone: 'Europe/Zagreb' },
    sources: ['Fiskalizacija 2.0, NN 89/25', 'Pravilnik o eRačunu, NN 11/2026'],
  }),
  row('CY', ['CY'], 'Cyprus', {
    modules: ['peppol_bis'],
    buyerScope: ['b2g'],
    start: 'none for suppliers',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: [EU_FACTSHEETS],
  }),
  row('CZ', ['CZ'], 'Czechia', {
    modules: ['en16931_ubl', 'zugferd'],
    buyerScope: [],
    start: 'none (EET 2.0 for point of sale B2C from 2027-01-01)',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: [EU_FACTSHEETS, 'Ministerstvo financí, EET 2.0'],
  }),
  row('DK', ['DK'], 'Denmark', {
    modules: ['peppol_bis'],
    buyerScope: ['b2g'],
    start: 'in force (B2G)',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Public buyers: NemHandel or Peppol',
    mandate: null,
    sources: [EU_FACTSHEETS],
  }),
  row('EE', ['EE'], 'Estonia', {
    modules: ['en16931_ubl'],
    buyerScope: ['b2b', 'b2g'],
    start: '2025-07-01, on the buyer’s request',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Buyers in the e-business register receive through an operator',
    mandate: null,
    sources: [EU_FACTSHEETS, 'Riigi Teataja, Accounting Act'],
  }),
  row('FI', ['FI'], 'Finland', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b', 'b2g'],
    start: '2019-04-01, on the buyer’s request',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'A buyer who demands an e-invoice receives through an operator or Peppol',
    mandate: null,
    sources: [EU_FACTSHEETS, 'Act 241/2019'],
  }),
  row('GR', ['GR', 'EL'], 'Greece', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2g', 'b2c'],
    start: '2026-03-02 (revenue above EUR 1m), 2026-11-02 others',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2026-03-02', timeZone: 'Europe/Athens' },
    sources: ['AADE A.1128/2025', 'AADE A.1197/2026'],
  }),
  row('HU', ['HU'], 'Hungary', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: 'in force (real-time reporting)',
    delivery: 'email_download',
    v1Support: 'later',
    v1Note: 'Every invoice is reported through the NAV API',
    mandate: null,
    sources: ['NAV, invoice data reporting'],
  }),
  row('IE', ['IE'], 'Ireland', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b'],
    start: '2028-11-01, 2029-11-01',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Until 2028-11-01, then a network',
    mandate: { scope: 'b2b_domestic', from: '2028-11-01', timeZone: 'Europe/Dublin' },
    sources: ['Revenue, VAT Modernisation timeline'],
  }),
  row('IT', ['IT'], 'Italy', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2g', 'b2c'],
    start: 'in force (SdI)',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2019-01-01', timeZone: 'Europe/Rome' },
    sources: ['Council Implementing Decision (EU) 2024/3150', 'Provvedimento 570041/2025'],
  }),
  row('LV', ['LV'], 'Latvia', {
    modules: ['en16931_ubl', 'peppol_bis'],
    buyerScope: ['b2b'],
    start: '2028-01-01',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Until 2028-01-01, then eAdrese or Peppol',
    mandate: { scope: 'b2b_domestic', from: '2028-01-01', timeZone: 'Europe/Riga' },
    sources: ['VID Latvia, e-invoicing guidance', 'Cabinet Regulation 154/2019'],
  }),
  row('LT', ['LT'], 'Lithuania', {
    modules: ['peppol_bis'],
    buyerScope: ['b2g'],
    start: 'in force (B2G)',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: [EU_FACTSHEETS],
  }),
  row('LU', ['LU'], 'Luxembourg', {
    modules: ['peppol_bis'],
    buyerScope: ['b2g'],
    start: 'in force (B2G), B2B bill 8815 for 2028',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: [EU_FACTSHEETS],
  }),
  row('MT', ['MT'], 'Malta', {
    modules: ['peppol_bis'],
    buyerScope: ['b2g'],
    start: 'none for suppliers',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: [EU_FACTSHEETS],
  }),
  row('NL', ['NL'], 'Netherlands', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b'],
    start: '2030-07-01 (planned)',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Until 2030-07-01',
    mandate: { scope: 'b2b_domestic', from: '2030-07-01', timeZone: 'Europe/Amsterdam' },
    sources: ['Rijksoverheid, cabinet decision 11 Sep 2026'],
  }),
  row('PL', ['PL'], 'Poland', {
    modules: ['national'],
    buyerScope: ['b2b'],
    start: '2026-02-01 / 2026-04-01 / 2027-01-01',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2026-02-01', timeZone: 'Europe/Warsaw' },
    sources: ['Ministerstwo Finansów, zakres obowiązkowego KSeF'],
  }),
  row('PT', ['PT'], 'Portugal', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: 'in force (certified software)',
    delivery: 'email_download',
    v1Support: 'later',
    v1Note: 'The issuing software must be AT-certified',
    mandate: null,
    sources: ['Portaria 195/2020'],
  }),
  row('RO', ['RO'], 'Romania', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2g', 'b2c'],
    start: 'in force (B2B since 2024-01-01)',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2024-01-01', timeZone: 'Europe/Bucharest' },
    sources: ['ANAF, OUG 89/2025', 'Council Implementing Decision (EU) 2023/1553'],
  }),
  row('SK', ['SK'], 'Slovakia', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b', 'b2g'],
    start: '2027-01-01',
    delivery: 'network_only',
    v1Support: 'file_only',
    v1Note: 'Peppol BIS file; delivery through the customer’s Peppol access point',
    mandate: { scope: 'b2b_domestic', from: '2027-01-01', timeZone: 'Europe/Bratislava' },
    sources: [EU_FACTSHEETS],
  }),
  row('SI', ['SI'], 'Slovenia', {
    modules: ['national', 'peppol_bis'],
    buyerScope: ['b2b'],
    start: '2028-01-01',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Until 2028-01-01, then a registered provider',
    mandate: { scope: 'b2b_domestic', from: '2028-01-01', timeZone: 'Europe/Ljubljana' },
    sources: ['ZIERDED, Uradni list RS 85/2025'],
  }),
  row('ES', ['ES'], 'Spain', {
    modules: ['en16931_ubl', 'peppol_bis'],
    buyerScope: ['b2b'],
    start: '2027-10-06 (above EUR 8m), 2028-10-06 others',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Until 2027-10-06, then the public solution or a platform',
    mandate: { scope: 'b2b_domestic', from: '2027-10-06', timeZone: 'Europe/Madrid' },
    sources: ['Real Decreto 238/2026', 'Orden HAC/1028/2026'],
  }),
  row('ES-VERIFACTU', ['ES'], 'Spain Verifactu', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: '2027-01-01 / 2027-07-01',
    delivery: 'email_download',
    v1Support: 'later',
    v1Note: 'Billing software rules (records and QR code)',
    mandate: null,
    sources: ['AEAT, Verifactu', 'RDL 15/2025'],
  }),
  row('SE', ['SE'], 'Sweden', {
    modules: ['peppol_bis'],
    buyerScope: ['b2g'],
    start: 'in force (B2G)',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Public buyers: Peppol',
    mandate: null,
    sources: [EU_FACTSHEETS, 'Law 2018:1277'],
  }),
  row('GB', ['GB', 'XI'], 'United Kingdom', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b', 'b2g'],
    start: '2029-04-01',
    delivery: 'email_download',
    v1Support: 'yes',
    v1Note: 'Until 2029-03-31, then an HMRC-certified access point',
    mandate: { scope: 'b2b_domestic', from: '2029-04-01', timeZone: 'Europe/London' },
    sources: ['HMRC, roadmap for e-invoicing implementation (28 Oct 2026)'],
  }),
  row('NO', ['NO'], 'Norway', {
    modules: ['peppol_bis'],
    buyerScope: ['b2b'],
    start: '2027-01-01',
    delivery: 'network_only',
    v1Support: 'file_only',
    v1Note: 'EHF (Peppol BIS) file; delivery through the customer’s Peppol access point',
    mandate: { scope: 'b2b_domestic', from: '2027-01-01', timeZone: 'Europe/Oslo' },
    sources: ['Stortinget, Lovvedtak 52 (2025-2026)'],
  }),
  row('CH', ['CH'], 'Switzerland', {
    modules: ['zugferd', 'pdf'],
    buyerScope: [],
    start: 'none',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: ['BAZG, E-Rechnung für Geschäftskunden'],
  }),
  row('AU', ['AU'], 'Australia', {
    modules: ['pint_anz'],
    buyerScope: [],
    start: 'none',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: ['ATO, eInvoicing by default guidance'],
  }),
  row('NZ', ['NZ'], 'New Zealand', {
    modules: ['pint_anz'],
    buyerScope: [],
    start: 'none',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: ['MBIE, government eInvoicing rules'],
  }),
  row('SG', ['SG'], 'Singapore', {
    modules: ['pint_sg'],
    buyerScope: ['b2b', 'b2c'],
    start: '2028-04-01 to 2031-04-01 by size',
    delivery: 'network_only',
    v1Support: 'file_only',
    v1Note: 'PINT SG file; delivery to IRAS through the customer’s InvoiceNow access point',
    mandate: null,
    sources: ['IRAS, GST InvoiceNow Requirement'],
  }),
  row('JP', ['JP'], 'Japan', {
    modules: ['jp_pint', 'pdf'],
    buyerScope: [],
    start: 'none',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: ['Digital Agency, electronic invoice FAQ'],
  }),
  row('MY', ['MY'], 'Malaysia', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: 'in force above RM3m',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2024-08-01', timeZone: 'Asia/Kuala_Lumpur' },
    sources: ['LHDN, e-Invois'],
  }),
  row('IN', ['IN'], 'India', {
    modules: ['national'],
    buyerScope: ['b2b'],
    start: 'in force (above INR 5 crore)',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2023-08-01', timeZone: 'Asia/Kolkata' },
    sources: ['GSTN, e-invoice portal'],
  }),
  row('MX', ['MX'], 'Mexico', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2g', 'b2c'],
    start: 'in force',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2014-01-01', timeZone: 'America/Mexico_City' },
    sources: ['SAT, Anexo 20'],
  }),
  row('BR', ['BR'], 'Brazil', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2g', 'b2c'],
    start: 'in force',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2008-04-01', timeZone: 'America/Sao_Paulo' },
    sources: ['Portal da NF-e', 'Lei Complementar 214/2025'],
  }),
  row('CA', ['CA'], 'Canada', {
    modules: ['pdf', 'peppol_bis'],
    buyerScope: [],
    start: 'none',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: ['Canada Revenue Agency'],
  }),
  row('US', ['US'], 'United States', {
    modules: ['pdf'],
    buyerScope: [],
    start: 'none',
    delivery: 'email_download',
    v1Support: 'yes',
    mandate: null,
    sources: ['US Treasury, Invoice Processing Platform'],
  }),
  row('SA', ['SA'], 'Saudi Arabia', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: 'waves, wave 25 from 2027-02-01',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2021-12-04', timeZone: 'Asia/Riyadh' },
    sources: ['ZATCA, E-Invoicing'],
  }),
  row('AE', ['AE'], 'United Arab Emirates', {
    modules: ['pint_ae'],
    buyerScope: ['b2b', 'b2g'],
    start: '2027-01-01 (AED 50m and above), 2027-07-01 others',
    delivery: 'network_only',
    v1Support: 'file_only',
    v1Note: 'PINT AE module in a later release',
    mandate: { scope: 'b2b_domestic', from: '2027-01-01', timeZone: 'Asia/Dubai' },
    sources: ['UAE MoF, Ministerial Decisions 243 and 244 of 2025'],
  }),
  row('OM', ['OM'], 'Oman', {
    modules: ['national'],
    buyerScope: ['b2b'],
    start: '2027-04-01 / 2027-10-01',
    delivery: 'network_only',
    v1Support: 'later',
    mandate: { scope: 'b2b_domestic', from: '2027-04-01', timeZone: 'Asia/Muscat' },
    sources: ['Decision 189/2026'],
  }),
  row('OTHER-CLEARANCE', [], 'Other clearance countries', {
    modules: ['national'],
    buyerScope: ['b2b', 'b2c'],
    start: 'in force',
    delivery: 'platform_only',
    v1Support: 'later',
    mandate: null,
    sources: ['National tax authorities'],
  }),
];

/** The rows of a country (code or English name, Greece also EL); none for an unknown value. */
export function einvoiceCountryRows(country: string | null | undefined): EInvoiceCountryRow[] {
  const code = toIso3166Alpha2(country);
  if (code == null) return [];
  return EINVOICE_COUNTRY_ROWS.filter((r) => r.countries.includes(code));
}

export function isEInvoiceFormat(value: unknown): value is EInvoiceFormat {
  return typeof value === 'string' && (EINVOICE_FORMATS as readonly string[]).includes(value);
}

export function isEInvoiceFormatChoice(value: unknown): value is EInvoiceFormatChoice {
  return (
    typeof value === 'string' && (EINVOICE_FORMAT_CHOICES as readonly string[]).includes(value)
  );
}

/** What the issue knows when it decides on an e-invoice. */
export interface EInvoiceRequirementFacts {
  sellerCountry: string | null;
  buyer: 'business' | 'consumer';
  buyerCountry: string | null;
  issuedAt: Date;
  currency: string;
  /** Gross total in cents; a credit note's negative total counts by its size. */
  grossCents: number;
  /** The customer's choice; null when the customer has none (consumers). */
  choice: EInvoiceFormatChoice | null;
}

export interface EInvoiceRequirement {
  format: EInvoiceFormat | null;
  reason: 'mandate' | 'choice' | 'none';
  /** The country row whose mandate applies. */
  rowId: string | null;
}

function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function mandateApplies(r: EInvoiceCountryRow, facts: EInvoiceRequirementFacts): boolean {
  const mandate = r.mandate;
  if (mandate == null || facts.buyer !== 'business') return false;
  // An unknown buyer country counts as domestic: the file then names the gap.
  const seller = toIso3166Alpha2(facts.sellerCountry);
  const buyer = toIso3166Alpha2(facts.buyerCountry);
  if (buyer != null && buyer !== seller) return false;
  if (localDate(facts.issuedAt, mandate.timeZone) < mandate.from) return false;
  const limit = mandate.smallInvoiceLimit;
  if (
    limit != null &&
    facts.currency.toUpperCase() === limit.currency &&
    Math.abs(facts.grossCents) <= limit.grossCents
  ) {
    return false;
  }
  return true;
}

/**
 * Whether an invoice gets an e-invoice and in which format: the customer's
 * format when it chose one, else the first format this release makes of the
 * seller country's mandate. A mandate this release has no module for gives no
 * file (the country row says so to the operator).
 */
export function einvoiceRequirement(facts: EInvoiceRequirementFacts): EInvoiceRequirement {
  const chosen = facts.choice != null && facts.choice !== 'auto' ? facts.choice : null;
  for (const r of einvoiceCountryRows(facts.sellerCountry)) {
    if (!mandateApplies(r, facts)) continue;
    const module = r.modules.find(isEInvoiceFormat) ?? null;
    if (module == null) continue;
    return { format: chosen ?? module, reason: 'mandate', rowId: r.id };
  }
  if (chosen != null) return { format: chosen, reason: 'choice', rowId: null };
  return { format: null, reason: 'none', rowId: null };
}

/**
 * The format of a driver's e-invoice opt-in: the first format this release
 * makes that the seller country names and that needs no network endpoint (a
 * driver has none), else ZUGFeRD (a PDF any reader opens, with the EN 16931 XML
 * inside).
 */
export function einvoiceOptInFormat(sellerCountry: string | null | undefined): EInvoiceFormat {
  for (const r of einvoiceCountryRows(sellerCountry)) {
    const module = r.modules.find((m) => isEInvoiceFormat(m) && !EINVOICE_NETWORK_FORMATS.has(m));
    if (module != null && isEInvoiceFormat(module)) return module;
  }
  return 'zugferd';
}
