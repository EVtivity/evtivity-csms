// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceDescriptionPart } from '../invoice-line-description.js';
import { isCustomInvoiceColumn } from '../invoice-template-document.js';
import type {
  InvoiceBlock,
  InvoiceRecipientField,
  InvoiceSellerField,
  InvoiceTemplateDocument,
  SessionTableColumn,
} from '../invoice-template-document.js';
import type {
  InvoiceFacts,
  InvoiceRuleItemKey,
  InvoiceRulesProfile,
  InvoiceTemplateFacts,
} from './types.js';

/** The § 33 UStDV small invoice profile is on and applies: an EUR invoice of at most 250 EUR gross, never under reverse charge. */
export function smallInvoiceApplies(
  document: Pick<InvoiceTemplateDocument, 'smallInvoiceProfile'>,
  invoice: { kind: string; currency: string; totalCents: number; reverseCharge?: boolean },
): boolean {
  return (
    document.smallInvoiceProfile &&
    invoice.reverseCharge !== true &&
    invoice.kind === 'invoice' &&
    invoice.currency.toUpperCase() === 'EUR' &&
    invoice.totalCents >= 0 &&
    invoice.totalCents <= 25_000
  );
}

type CheckStatus = 'shown' | 'missing' | 'conditional';

interface CheckContext {
  document: InvoiceTemplateDocument;
  profile: InvoiceRulesProfile;
  facts: InvoiceFacts | undefined;
  template: InvoiceTemplateFacts | undefined;
}

function status(shown: boolean): CheckStatus {
  return shown ? 'shown' : 'missing';
}

function blockVisible(document: InvoiceTemplateDocument, type: InvoiceBlock): boolean {
  return document.blocks.some((block) => block.type === type && block.visible);
}

function small(ctx: CheckContext): boolean {
  return ctx.facts != null && smallInvoiceApplies(ctx.document, ctx.facts);
}

/** A seller field prints in the seller block or the footer, or the letterhead carries it. */
function sellerShows(ctx: CheckContext, ...fields: InvoiceSellerField[]): boolean {
  if (ctx.document.letterheadCarriesSellerDetails) return true;
  return ctx.document.sellerFields.some((f) => fields.includes(f.field) && f.visible);
}

function sellerTaxShows(ctx: CheckContext, ...fields: InvoiceSellerField[]): boolean {
  return !small(ctx) && sellerShows(ctx, ...fields);
}

function recipientShows(ctx: CheckContext, ...fields: InvoiceRecipientField[]): boolean {
  if (small(ctx)) return false;
  return fields.every((field) =>
    ctx.document.recipientFields.some((f) => f.field === field && f.visible),
  );
}

/** Columns, description parts and the custom column text print only while the line table does. */
function table(ctx: CheckContext): boolean {
  return blockVisible(ctx.document, 'sessionTable');
}

function column(ctx: CheckContext, ...keys: SessionTableColumn[]): boolean {
  return (
    table(ctx) &&
    ctx.document.columns.some((c) => !isCustomInvoiceColumn(c) && keys.includes(c.key))
  );
}

function descriptionPart(ctx: CheckContext, ...parts: InvoiceDescriptionPart[]): boolean {
  return (
    column(ctx, 'description') && ctx.document.description.parts.some((p) => parts.includes(p))
  );
}

function customText(ctx: CheckContext, ...variables: string[]): boolean {
  if (!table(ctx)) return false;
  return ctx.document.columns.some(
    (c) =>
      isCustomInvoiceColumn(c) &&
      variables.some((name) => new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(c.text)),
  );
}

function everyExemptionNote(ctx: CheckContext): boolean {
  return Object.values(ctx.document.texts).every((t) => t.zeroRateNote.trim() !== '');
}

/** At a save with an active 0 % tariff, any invoice language can carry a 0 % line. */
function exemptionNoteText(ctx: CheckContext): CheckStatus {
  if (ctx.facts != null) {
    return status(ctx.document.texts[ctx.facts.language].zeroRateNote.trim() !== '');
  }
  return ctx.template?.zeroRateTariffActive === true
    ? status(everyExemptionNote(ctx))
    : 'conditional';
}

/** The renderer prints amounts in the invoice currency only, never a converted tax amount. */
function currencyShown(ctx: CheckContext): CheckStatus {
  const currency = ctx.facts?.currency ?? ctx.template?.currency;
  if (currency == null) return 'conditional';
  const national = ctx.profile.nationalCurrency;
  return status(national == null || currency.toUpperCase() === national);
}

const CHECKS: Record<InvoiceRuleItemKey, (ctx: CheckContext) => CheckStatus> = {
  // The seller's name always prints, and the DIN sender line holds the full address.
  sellerName: () => 'shown',
  sellerAddress: (ctx) =>
    status(ctx.document.addressPreset !== 'standard' || sellerShows(ctx, 'address')),
  sellerTaxId: (ctx) => status(sellerTaxShows(ctx, 'vatId', 'taxNumber')),
  // A reverse charge invoice prints both VAT IDs even when the template hides them.
  sellerVatId: (ctx) => status(ctx.facts?.reverseCharge === true || sellerTaxShows(ctx, 'vatId')),
  // The recipient's name always prints, except on a § 33 UStDV small invoice.
  buyerName: (ctx) => status(!small(ctx)),
  buyerAddress: (ctx) => status(recipientShows(ctx, 'street', 'postalCodeCity')),
  buyerTaxId: (ctx) => status(ctx.facts?.reverseCharge === true || recipientShows(ctx, 'taxId')),
  // The number, issue date and service date rows have fixed places.
  invoiceNumber: () => 'shown',
  issueDate: () => 'shown',
  serviceDate: () => 'shown',
  serviceType: (ctx) => status(descriptionPart(ctx, 'summary')),
  // Session lines print their kWh in the summary; energy columns, parts and the custom text count too.
  quantity: (ctx) =>
    status(
      column(ctx, 'quantity', 'energyKwh') ||
        descriptionPart(ctx, 'summary', 'energy') ||
        customText(ctx, 'energyKwh'),
    ),
  unitPrice: (ctx) => status(column(ctx, 'unitPrice', 'pricePerKwh')),
  netPerRate: (ctx) => status(blockVisible(ctx.document, 'taxSummary')),
  netPerLine: (ctx) => status(column(ctx, 'net') && blockVisible(ctx.document, 'totals')),
  taxRate: (ctx) => status(column(ctx, 'taxRate') || blockVisible(ctx.document, 'taxSummary')),
  taxAmount: (ctx) =>
    status(blockVisible(ctx.document, 'totals') || blockVisible(ctx.document, 'taxSummary')),
  grossTotal: (ctx) => status(blockVisible(ctx.document, 'totals')),
  exemptionNote: exemptionNoteText,
  // Australia and Canada: the rate per line, or the exemption note, shows each line's tax status.
  taxStatusPerLine: (ctx) => {
    if (column(ctx, 'taxRate')) return 'shown';
    if (ctx.facts != null) return exemptionNoteText(ctx);
    return status(everyExemptionNote(ctx));
  },
  // The renderer prints the note on every reverse charge invoice, in the invoice language.
  reverseChargeNote: (ctx) => (ctx.facts == null ? 'conditional' : 'shown'),
  currency: currencyShown,
  taxInvoiceTitle: (ctx) =>
    status(/tax\s+invoice/i.test(ctx.document.labels[ctx.facts?.language ?? 'en'].title)),
  paymentTerms: (ctx) => status(blockVisible(ctx.document, 'paymentDetails')),
  creditNoteReference: (ctx) => status(blockVisible(ctx.document, 'creditNoteReference')),
  evseId: (ctx) =>
    status(column(ctx, 'evse') || descriptionPart(ctx, 'evse') || customText(ctx, 'evse')),
  businessLocation: (ctx) =>
    status(
      column(ctx, 'site', 'station') ||
        descriptionPart(ctx, 'place', 'site', 'station') ||
        customText(ctx, 'site', 'station'),
    ),
};

/** Whether the document prints an item, under the facts when given. */
export function checkRuleItem(
  key: InvoiceRuleItemKey,
  document: InvoiceTemplateDocument,
  profile: InvoiceRulesProfile,
  facts: InvoiceFacts | undefined,
  template?: InvoiceTemplateFacts,
): CheckStatus {
  return CHECKS[key]({ document, profile, facts, template });
}
