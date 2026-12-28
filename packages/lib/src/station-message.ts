// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { minutesText } from './duration-text.js';
import {
  formatFlatPrice,
  formatTariffSummary,
  formatUnitPrice,
  formatUnitPriceWithLabel,
} from './currency.js';
import { formatNumber, resolveLocale } from './number.js';
import { compileAllowedTemplate, type TemplateRenderer } from './template-safety.js';
import {
  formatTaxRatePercent,
  tariffPriceView,
  unitPriceForDisplay,
  type PriceDisplay,
  type TaxBasis,
} from './price-display.js';
import {
  DEFAULT_STATION_MESSAGE_LANGUAGE,
  STATION_PER_MINUTE_LABELS,
  STATION_PRICE_SUMMARY_LABELS,
  isStationMessageLanguage,
  type StationMessageLanguage,
} from './station-message-defaults.js';

export type StationMessageState =
  // State-bound slots (9000-9005) shown by the station based on its current
  // MessageState. Pushed by the connector-status / transaction-event listeners.
  | 'available'
  | 'occupied'
  | 'reserved'
  | 'charging'
  | 'suspended'
  | 'discharging'
  | 'faulted'
  | 'unavailable'
  // Event-bound one-shot messages (slot 9010) dispatched on demand by
  // server-side flows (e.g. payment gate stopping a session). Not bound to a
  // MessageState, render via dispatchOneShotStationMessage and auto-clear
  // after a short TTL.
  | 'payment_failed'
  | 'payment_required'
  | 'guest_unauthorized'
  | 'unauthorized'
  | 'prepaid_exhausted'
  | 'account_credit_limit'
  | 'card_monthly_limit'
  | 'card_charge_scope'
  | 'usage_limit'
  // Payment terminal prompts (features/payment-terminals.md): a reader
  // without its own screen (VP7200) shows them on the station display.
  | 'terminal_card'
  | 'terminal_result'
  | 'terminal_receipt';

export interface StationMessageContext {
  companyName: string;
  /**
   * The `stationMessage.brandLine` setting. Empty, blank or absent renders
   * nothing, and its line is left out (no company name fallback).
   */
  brandLine?: string;
  stationOcppId: string;
  pricingDisplay?: string;
  /** Single unit prices as shown (net or gross per company.priceDisplay), without units. */
  energyPrice?: string;
  timePrice?: string;
  sessionFee?: string;
  idleFee?: string;
  /** Tax rate of the shown prices in the display language ("19", "7,5"). Empty without tax. */
  taxRatePercent?: string;
  /** True when the shown prices include the tax (company.priceDisplay = gross). */
  pricesIncludeTax?: boolean;
  energyKwh?: string;
  powerKw?: string;
  costFormatted?: string;
  elapsedFormatted?: string;
  idleFeeRate?: string;
  supportPhone?: string;
  driverFirstName?: string;
  reservationExpiresAt?: string;
  /** Payment terminal prompts: the hold or the paid amount, formatted in the company currency. */
  terminalAmount?: string;
  /** Payment terminal result: the card was approved (else declined or released). */
  paymentApproved?: boolean;
  /** Payment terminal result of a station-wide start: the station starts on the connector plugged in. */
  plugInAnyConnector?: boolean;
  /** Payment terminal receipt link. */
  receiptUrl?: string;
}

/** The price variables of a station message, in the display language. */
export type StationPriceContext = Required<
  Pick<
    StationMessageContext,
    | 'pricingDisplay'
    | 'energyPrice'
    | 'timePrice'
    | 'sessionFee'
    | 'idleFee'
    | 'taxRatePercent'
    | 'pricesIncludeTax'
  >
>;

/**
 * The tax note variables for prices shown with a tax rate: `taxRatePercent`
 * is empty when there is no tax, `pricesIncludeTax` follows the display.
 */
export function stationTaxNoteContext(
  taxRate: number,
  priceDisplay: PriceDisplay,
  language: StationMessageLanguage,
): Pick<StationPriceContext, 'taxRatePercent' | 'pricesIncludeTax'> {
  const hasTax = taxRate > 0;
  return {
    taxRatePercent: hasTax ? formatTaxRatePercent(taxRate, language) : '',
    pricesIncludeTax: hasTax && priceDisplay === 'gross',
  };
}

/** The tariff prices a station screen shows. */
export interface StationPriceTariff {
  pricePerKwh: string | number | null;
  pricePerMinute: string | number | null;
  pricePerSession: string | number | null;
  idleFeePricePerMinute: string | number | null;
  taxRate: string | number | null;
}

/**
 * Price variables for the Available screen: the tariff's prices as the
 * company shows them (company.priceDisplay), each through formatUnitPrice in
 * the company currency and the display language, plus the tax note variables.
 * A null tariff gives empty prices and no tax note.
 *
 * With `byKind` (a station with AC and DC EVSEs whose AC and DC prices
 * differ), every price variable names both kinds ("AC: ... | DC: ..." for
 * the summary, "AC 0,30 € / DC 0,60 €" for a single price), and the tax note
 * shows only when both kinds have the same tax rate.
 */
export function buildStationPriceContext(input: {
  tariff: StationPriceTariff | null;
  /** The AC and DC tariffs of a station whose AC and DC prices differ. */
  byKind?: { ac: StationPriceTariff; dc: StationPriceTariff } | null;
  priceDisplay: PriceDisplay;
  /** The tax basis the tariff prices are entered in (company.taxBasis). */
  taxBasis: TaxBasis;
  pricingFormat: string;
  currency: string;
  language: StationMessageLanguage;
}): StationPriceContext {
  const { byKind } = input;
  if (byKind != null) {
    const ac = buildStationPriceContext({ ...input, tariff: byKind.ac, byKind: null });
    const dc = buildStationPriceContext({ ...input, tariff: byKind.dc, byKind: null });
    const both = (a: string, d: string): string =>
      a === '' && d === '' ? '' : `AC ${a === '' ? '-' : a} / DC ${d === '' ? '-' : d}`;
    const sameTax = ac.taxRatePercent === dc.taxRatePercent;
    return {
      pricingDisplay: `AC: ${ac.pricingDisplay} | DC: ${dc.pricingDisplay}`,
      energyPrice: both(ac.energyPrice, dc.energyPrice),
      timePrice: both(ac.timePrice, dc.timePrice),
      sessionFee: both(ac.sessionFee, dc.sessionFee),
      idleFee: both(ac.idleFee, dc.idleFee),
      taxRatePercent: sameTax ? ac.taxRatePercent : '',
      pricesIncludeTax: sameTax && ac.pricesIncludeTax,
    };
  }
  const { tariff, priceDisplay, currency, language } = input;
  if (tariff == null) {
    return {
      pricingDisplay: '',
      energyPrice: '',
      timePrice: '',
      sessionFee: '',
      idleFee: '',
      taxRatePercent: '',
      pricesIncludeTax: false,
    };
  }
  const view = tariffPriceView(tariff, priceDisplay, input.taxBasis);
  const format = input.pricingFormat === 'standard' ? 'standard' : 'compact';
  const price = (value: number | null): string =>
    value == null ? '' : formatUnitPrice(value, currency, language);
  return {
    pricingDisplay: formatTariffSummary(
      view,
      STATION_PRICE_SUMMARY_LABELS[language][format],
      currency,
      language,
    ),
    energyPrice: price(view.energy),
    timePrice: price(view.time),
    sessionFee: view.session == null ? '' : formatFlatPrice(view.session, currency, language),
    idleFee: price(view.idle),
    ...stationTaxNoteContext(view.taxRate, priceDisplay, language),
  };
}

/**
 * The `idleFeeRate` variable: the idle fee per minute (stored in the tax
 * basis) as the company shows prices, with the per-minute unit of the display
 * language ("0,119 €/Min."). Empty when there is no idle fee.
 */
export function formatStationIdleFeeRate(input: {
  pricePerMinute: string | number | null;
  taxRate: string | number | null;
  priceDisplay: PriceDisplay;
  taxBasis: TaxBasis;
  currency: string;
  language: StationMessageLanguage;
}): string {
  const price = unitPriceForDisplay(
    input.pricePerMinute,
    input.taxRate,
    input.priceDisplay,
    input.taxBasis,
  );
  if (price == null) return '';
  return formatUnitPriceWithLabel(
    price,
    STATION_PER_MINUTE_LABELS[input.language],
    input.currency,
    input.language,
  );
}

/**
 * A clock time on a station screen in the display language ("3:45 PM",
 * "15:45"), in the given time zone (the station's site) or the process's.
 */
export function formatStationTime(
  date: Date,
  language: StationMessageLanguage,
  timeZone?: string,
): string {
  return date.toLocaleTimeString(resolveLocale(language), {
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone != null ? { timeZone } : {}),
  });
}

/** Time since a session started, in the display language; empty for a missing or future start. */
export function formatStationElapsed(
  startedAt: Date | string | null,
  language: StationMessageLanguage,
  now: number = Date.now(),
): string {
  if (startedAt == null) return '';
  const start = startedAt instanceof Date ? startedAt : new Date(startedAt);
  const ms = now - start.getTime();
  if (Number.isNaN(ms) || ms < 0) return '';
  return minutesText(Math.floor(ms / 60_000), language);
}

/** A measurement (kWh, kW) with one decimal in the display language ("12.4", "12,4"). */
export function formatStationQuantity(value: number, language: StationMessageLanguage): string {
  return formatNumber(value, language, 1);
}

interface CachedTemplate {
  cacheKey: string;
  template: TemplateRenderer;
  expiresAt: number;
}

const CACHE_TTL_MS = 60 * 1000;
const templateCache = new Map<string, CachedTemplate>();
/** The template reads under way: renders that miss the cache at once share one read. */
const templateLoads = new Map<string, Promise<TemplateRenderer | null>>();
let cacheGeneration = 0;

export function clearStationMessageCache(): void {
  templateCache.clear();
  // A read that began before the change is neither shared with a render after it nor cached.
  templateLoads.clear();
  cacheGeneration++;
}

interface DatabaseModule {
  db: {
    select: (selection: Record<string, unknown>) => {
      from: (table: unknown) => {
        where: (cond: unknown) => Promise<Array<{ body: string; updatedAt: Date }>>;
      };
    };
  };
  stationMessageTemplates: {
    body: unknown;
    updatedAt: unknown;
    state: unknown;
    language: unknown;
  };
  getStationMessageLanguage: () => Promise<string>;
}

async function loadDatabase(): Promise<DatabaseModule> {
  return (await import('@evtivity/database')) as unknown as DatabaseModule;
}

/** Reads a template into the cache. Null when no row exists. */
async function loadTemplate(
  state: StationMessageState,
  lang: StationMessageLanguage,
  key: string,
): Promise<TemplateRenderer | null> {
  const generation = cacheGeneration;
  const cached = templateCache.get(key);
  const dbModule = await loadDatabase();
  const drizzle = (await import('drizzle-orm')) as unknown as {
    eq: (left: unknown, right: unknown) => unknown;
    and: (...conditions: unknown[]) => unknown;
  };

  const rows = await dbModule.db
    .select({
      body: dbModule.stationMessageTemplates.body,
      updatedAt: dbModule.stationMessageTemplates.updatedAt,
    })
    .from(dbModule.stationMessageTemplates)
    .where(
      drizzle.and(
        drizzle.eq(dbModule.stationMessageTemplates.state, state),
        drizzle.eq(dbModule.stationMessageTemplates.language, lang),
      ),
    );

  const row = rows[0];
  if (row == null) return null;

  const cacheKey = `${key}:${row.updatedAt.getTime().toString()}`;
  if (cached != null && cached.cacheKey === cacheKey) {
    cached.expiresAt = Date.now() + CACHE_TTL_MS;
    return cached.template;
  }
  const template = compileAllowedTemplate(row.body, { noEscape: true });
  if (generation === cacheGeneration) {
    templateCache.set(key, { cacheKey, template, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return template;
}

/**
 * Renders the operator's template for a state in a display language. Without
 * a language, the `stationMessage.language` setting decides (one-shot
 * messages). Returns '' when no template row exists.
 */
export async function renderStationMessage(
  state: StationMessageState,
  ctx: StationMessageContext,
  language?: StationMessageLanguage,
): Promise<string> {
  let lang: StationMessageLanguage = DEFAULT_STATION_MESSAGE_LANGUAGE;
  if (language != null) {
    lang = language;
  } else {
    const configured = await (await loadDatabase()).getStationMessageLanguage();
    if (isStationMessageLanguage(configured)) lang = configured;
  }

  const key = `${state}:${lang}`;
  const cached = templateCache.get(key);
  let template: TemplateRenderer | null;
  if (cached != null && cached.expiresAt > Date.now()) {
    template = cached.template;
  } else {
    let load = templateLoads.get(key);
    if (load == null) {
      const started = loadTemplate(state, lang, key).finally(() => {
        if (templateLoads.get(key) === started) templateLoads.delete(key);
      });
      load = started;
      templateLoads.set(key, load);
    }
    template = await load;
  }
  if (template == null) return '';

  const renderContext: Record<string, string | boolean> = {
    companyName: ctx.companyName,
    brandLine: ctx.brandLine?.trim() ?? '',
    stationOcppId: ctx.stationOcppId,
    pricingDisplay: ctx.pricingDisplay ?? '',
    energyPrice: ctx.energyPrice ?? '',
    timePrice: ctx.timePrice ?? '',
    sessionFee: ctx.sessionFee ?? '',
    idleFee: ctx.idleFee ?? '',
    taxRatePercent: ctx.taxRatePercent ?? '',
    pricesIncludeTax: ctx.pricesIncludeTax ?? false,
    energyKwh: ctx.energyKwh ?? '',
    powerKw: ctx.powerKw ?? '',
    costFormatted: ctx.costFormatted ?? '',
    elapsedFormatted: ctx.elapsedFormatted ?? '',
    idleFeeRate: ctx.idleFeeRate ?? '',
    supportPhone: ctx.supportPhone ?? '',
    driverFirstName: displayDriverName(ctx.driverFirstName ?? ''),
    reservationExpiresAt: ctx.reservationExpiresAt ?? '',
  };

  return finishStationMessage(template(renderContext));
}

/** Longest driver first name a station display shows. */
export const DISPLAY_DRIVER_NAME_MAX = 20;

/**
 * The driver's first name as a public station display shows it: control
 * characters and line breaks become spaces, runs of spaces collapse, and the
 * result is cut to DISPLAY_DRIVER_NAME_MAX characters, so a driver cannot put
 * their own lines (a URL, a fake notice) on a charger screen.
 */
export function displayDriverName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const oneLine = name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
  const collapsed = oneLine.replace(/\s+/g, ' ').trim();
  return Array.from(collapsed).slice(0, DISPLAY_DRIVER_NAME_MAX).join('').trimEnd();
}

/**
 * The last step of every station message render (stations and the template
 * preview): trailing spaces are cut from each line and lines left blank are
 * dropped, so an empty variable (an empty brand line, no support phone)
 * leaves no blank line and no dangling space on the display.
 */
export function finishStationMessage(rendered: string): string {
  return rendered
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .join('\n');
}
