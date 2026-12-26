// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CardSection } from '@/components/ui/card-section';
import { Fragment, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Clock } from 'lucide-react';
import {
  priceForDisplay,
  resolveTaxBasis,
  type PriceDisplay,
  type TaxBasis,
} from '@evtivity/lib/price-display';
import {
  formatCents,
  formatClockTime,
  formatFlatPrice,
  formatMonthDay,
  formatNumberUpTo,
  formatTaxPercent,
  formatUnitPrice,
} from '@/lib/utils';
import { DisclosureButton } from '@/components/ui/disclosure-button';
import { localTimeText } from '@/lib/local-time-text';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import type { DriverBilling } from '@/lib/fleet-billing';

export interface TariffRestrictionsLite {
  timeRange?: { startTime: string; endTime: string };
  daysOfWeek?: number[];
  dateRange?: { startDate: string; endDate: string };
  holidays?: boolean;
  energyThresholdKwh?: number;
}

export interface PricingInfo {
  currency: string;
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  /** Reservation holding fee per minute (the no-show fee of a reservation made now). */
  reservationFeePerMinute?: string | null;
  taxRate: string | null;
  /** How the prices are entered: excluding ('net') or including ('gross') tax. */
  taxBasis?: TaxBasis;
  isFreeVend?: boolean;
  restrictions?: TariffRestrictionsLite | null;
  /** How the driver pays a session started here; null at a free vend site. */
  billing?: DriverBilling | null;
  /** IANA timezone of the site, the one time and day restrictions are evaluated in. */
  timezone?: string | null;
  /** True when the price can switch mid-session (split billing with restricted tariffs). */
  priceChangesDuringSession?: boolean;
  /** Minutes after charging ended before the idle fee starts. */
  idleGraceMinutes?: number;
  /** The prices that follow these within the next hours, one per charging kind at most. */
  nextPrices?: NextPrice[];
  /** The prices of other times that differ from these, the most specific first. */
  otherPrices?: OtherPrice[];
  /** Amount held on the payment method at the start; null when nothing is held. */
  holdCents?: number | null;
  /** Split billing can move a free start to a paid tariff (needs a payment method). */
  paidTariffAhead?: boolean;
  /**
   * The AC and DC prices of a station with AC and DC EVSEs whose prices
   * differ (AC and DC tariffs), shown side by side. Empty or absent otherwise.
   */
  byChargingKind?: ChargingKindPrice[];
  /** Max current per phase load management gives an AC session on this tariff; null for none. */
  maxCurrentA?: number | null;
  /** The kind the prices are for: null at a station with AC and DC EVSEs. */
  chargingKind?: 'ac' | 'dc' | null;
  /** Free or paid per EVSE for this driver, as the start decides it. */
  evseFree?: Array<{ evseId: number; free: boolean; chargingKind?: 'ac' | 'dc' | null }>;
}

/** The prices of other times, days, seasons or energy amounts. */
export interface OtherPrice {
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  reservationFeePerMinute?: string | null;
  taxRate: string | null;
  /** Null: every time the other prices do not name. */
  restrictions: TariffRestrictionsLite | null;
  chargingKind: 'ac' | 'dc' | null;
  /** True for prices `nextPrices` lists too. */
  isNext?: boolean;
}

/** The prices that follow the prices of now within the next hours. */
export type NextPrice = Omit<OtherPrice, 'restrictions' | 'isNext'> & { startsAt: string };

export interface ChargingKindPrice {
  chargingKind: 'ac' | 'dc';
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  reservationFeePerMinute?: string | null;
  taxRate: string | null;
  restrictions?: TariffRestrictionsLite | null;
  maxCurrentA?: number | null;
}

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** Days of the week from Monday on, three or more in a row as a span: "Mon–Fri", "Sat, Sun". */
function formatDays(days: readonly number[], t: TFunction): string {
  const fromMonday = [...new Set(days)].map((d) => (d + 6) % 7).sort((a, b) => a - b);
  const name = (d: number): string => t(`charger.day.${DAY_KEYS[(d + 1) % 7] ?? 'sun'}`);
  const spans: number[][] = [];
  for (const day of fromMonday) {
    const last = spans.at(-1);
    if (last != null && last.at(-1) === day - 1) last.push(day);
    else spans.push([day]);
  }
  return spans
    .flatMap((span) =>
      span.length > 2 ? [`${name(span[0] ?? 0)}–${name(span.at(-1) ?? 0)}`] : span.map(name),
    )
    .join(', ');
}

/** A time of a tariff ("17:00") as the language writes it: "5:00 PM", "17:00". */
function wallClock(time: string): string {
  return formatClockTime(`2024-01-01T${time}:00Z`, 'UTC');
}

function formatRestrictions(
  r: TariffRestrictionsLite | null | undefined,
  t: TFunction,
): string | null {
  if (r == null) return null;
  if (r.energyThresholdKwh != null) {
    return t('charger.restrictionEnergyThreshold', { kwh: r.energyThresholdKwh });
  }
  if (r.holidays === true) return t('charger.restrictionHolidays');
  if (r.dateRange != null) {
    return t('charger.restrictionDateRange', {
      start: formatMonthDay(r.dateRange.startDate),
      end: formatMonthDay(r.dateRange.endDate),
    });
  }
  const parts: string[] = [];
  if (r.daysOfWeek != null && r.daysOfWeek.length > 0) parts.push(formatDays(r.daysOfWeek, t));
  if (r.timeRange != null) {
    parts.push(`${wallClock(r.timeRange.startTime)}–${wallClock(r.timeRange.endTime)}`);
  } else if (parts.length > 0) {
    // Days without a time window apply for the whole day.
    parts.push(t('charger.restrictionAllDay'));
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/** True when the restriction depends on the time of day or the day of week. */
function hasTimeOrDayRestriction(r: TariffRestrictionsLite | null | undefined): boolean {
  if (r == null) return false;
  return r.timeRange != null || (r.daysOfWeek != null && r.daysOfWeek.length > 0);
}

type Prices = Pick<
  PricingInfo,
  | 'pricePerKwh'
  | 'pricePerMinute'
  | 'pricePerSession'
  | 'idleFeePricePerMinute'
  | 'reservationFeePerMinute'
  | 'taxRate'
>;

interface PriceRow {
  part: 'energy' | 'time' | 'session' | 'idle' | 'reservation';
  label: string;
  value: string;
  /** When the part is due, for the parts a driver may not expect. */
  hint: string | null;
}

/** How the driver sees amounts: the currency, the way prices are entered and shown. */
interface PriceFormat {
  currency: string;
  basis: TaxBasis;
  priceDisplay: PriceDisplay;
}

/** A tariff's parts above 0, each named with its unit, in the driver's price display. */
function priceRows(
  prices: Prices,
  format: PriceFormat,
  idleGraceMinutes: number,
  t: TFunction,
): PriceRow[] {
  const rate = prices.taxRate != null ? Number(prices.taxRate) : 0;
  const shown = (price: number): number =>
    priceForDisplay(price, rate, format.priceDisplay, format.basis);
  const unit = (price: number, per: string): string =>
    `${formatUnitPrice(shown(price), format.currency)}/${t(per)}`;
  const time = Number(prices.pricePerMinute ?? 0);
  const amounts: Array<[PriceRow['part'], number]> = [
    ['energy', Number(prices.pricePerKwh ?? 0)],
    ['time', time],
    ['session', Number(prices.pricePerSession ?? 0)],
    ['idle', Number(prices.idleFeePricePerMinute ?? 0)],
    ['reservation', Number(prices.reservationFeePerMinute ?? 0)],
  ];
  const idleHint = [
    idleGraceMinutes > 0
      ? t('charger.price.idleAfter', { count: idleGraceMinutes })
      : t('charger.price.idleAtOnce'),
    // Both run for the same minutes, so the driver reads it before parking on.
    time > 0 ? t('charger.price.idleAndTime') : null,
  ]
    .filter((part) => part != null)
    .join(' ');
  const hints: Partial<Record<PriceRow['part'], string>> = {
    session: t('charger.price.sessionHint'),
    idle: idleHint,
    reservation: t('charger.price.reservationHint'),
  };
  const rows = amounts
    .filter(([, amount]) => amount > 0)
    .map(
      ([part, amount]): PriceRow => ({
        part,
        label: t(`charger.price.${part}`),
        value:
          part === 'session'
            ? // A flat amount, shown rounded to the cent as it is billed.
              formatFlatPrice(shown(amount), format.currency)
            : unit(amount, part === 'energy' ? 'charger.unitKwh' : 'charger.unitMin'),
        hint: hints[part] ?? null,
      }),
    );
  // Only fees around the charging: say that the charging itself costs nothing.
  const chargingIsFree =
    rows.length > 0 && rows.every((row) => row.part === 'idle' || row.part === 'reservation');
  return chargingIsFree
    ? [
        {
          part: 'energy',
          label: t('charger.price.charging'),
          value: t('charger.pricingFree'),
          hint: null,
        },
        ...rows,
      ]
    : rows;
}

/** The same parts as one line: "$0.68/kWh, $0.10/min, start $2.50, idle $0.50/min". */
function CompactPrices({ rows }: { rows: PriceRow[] }): React.JSX.Element {
  const { t } = useTranslation();
  const parts =
    rows.length === 0
      ? [t('charger.pricingFree')]
      : rows.map((row) =>
          row.part === 'session' || row.part === 'idle' || row.part === 'reservation'
            ? t(`charger.price.short.${row.part}`, { price: row.value })
            : row.value,
        );
  return (
    <span className="font-medium">
      {parts.map((part, index) => (
        <Fragment key={part}>
          {index > 0 && ' '}
          {/* A line breaks between the parts, never inside one. */}
          <span className="whitespace-nowrap">
            {part}
            {index < parts.length - 1 && ','}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** One period: when it applies and its prices, in one line where both fit. */
function Period({
  label,
  rows,
  tax,
  testId,
}: {
  label: string | null;
  rows: PriceRow[];
  tax: string | null;
  testId?: string;
}): React.JSX.Element {
  return (
    <div className="text-sm" data-testid={testId}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        {label != null && <span className="text-muted-foreground">{label}</span>}
        <CompactPrices rows={rows} />
      </div>
      <Note text={tax} />
    </div>
  );
}

function taxNote(taxRate: string | null, priceDisplay: PriceDisplay, t: TFunction): string | null {
  const rate = taxRate != null ? Number(taxRate) : 0;
  return rate > 0
    ? t(priceDisplay === 'gross' ? 'charger.taxIncluded' : 'charger.taxExcluded', {
        rate: formatTaxPercent(rate),
      })
    : null;
}

function PriceTable({ rows }: { rows: PriceRow[] }): React.JSX.Element {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return <p className="text-sm font-medium">{t('charger.pricingFree')}</p>;
  }
  return (
    <DescriptionList className="space-y-1.5" data-testid="price-parts">
      {rows.map((row) => (
        <DescriptionItem
          key={row.part}
          valueTestId={`price-${row.part}`}
          valueClassName="shrink-0 font-semibold"
          label={
            <>
              {row.label}
              {row.hint != null && <span className="block text-xs">{row.hint}</span>}
            </>
          }
        >
          {row.value}
        </DescriptionItem>
      ))}
    </DescriptionList>
  );
}

/**
 * Everything a driver or guest can be charged at a charger, on the page where they
 * decide. Always open: the prices of now, part by part; the prices that follow within the
 * next hours; the prices from an energy amount on; tax, the hold and whether the price can
 * change. The other periods stand behind a button that names how many there are, closed at
 * first. `summary` is the short form of the checkout, after the page that showed it all: the
 * prices of now in one line, everything else behind the same button.
 *
 * Parts the tariff does not have are not named. The prices come from the API, from the
 * resolver that bills the session; the page only shows them with or without tax as the
 * driver chose.
 */
export function PricingDisplay({
  pricing,
  priceDisplay,
  showReservationFee = false,
  holdCents = null,
  summary = false,
  evseId = null,
}: {
  pricing: PricingInfo;
  priceDisplay: PriceDisplay;
  /** Only for drivers who can reserve; a guest never pays it. */
  showReservationFee?: boolean;
  /** Names the hold of the start; left out where nothing is started or held. */
  holdCents?: number | null;
  /** The short form of the checkout. */
  summary?: boolean;
  /** The chosen port: at a charger with AC and DC prices its own come first. */
  evseId?: number | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  // Kept while the page is open, also when the prices are read again.
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const format: PriceFormat = {
    currency: pricing.currency,
    basis: resolveTaxBasis(pricing.taxBasis),
    priceDisplay,
  };
  const chosenKind = pricing.evseFree?.find((e) => e.evseId === evseId)?.chargingKind ?? null;
  const kinds = [...(pricing.byChargingKind ?? [])].sort(
    (a, b) => Number(b.chargingKind === chosenKind) - Number(a.chargingKind === chosenKind),
  );
  const others = pricing.otherPrices ?? [];

  if (pricing.isFreeVend === true) {
    return (
      <div className="text-center space-y-1">
        <p className="text-base font-semibold text-success">{t('charger.freeVendBadge')}</p>
        <p className="text-xs text-muted-foreground">{t('charger.freeVendDescription')}</p>
      </div>
    );
  }

  const shownPrices = (prices: Prices): Prices =>
    showReservationFee ? prices : { ...prices, reservationFeePerMinute: null };
  const grace = pricing.idleGraceMinutes ?? 0;
  const blocks =
    kinds.length > 1
      ? kinds.map((kind) => ({
          key: kind.chargingKind,
          title: t(
            kind.chargingKind === 'ac' ? 'charger.chargingKindAc' : 'charger.chargingKindDc',
          ),
          prices: kind,
          restrictions: kind.restrictions,
          current:
            kind.maxCurrentA != null
              ? t('charger.maxCurrent', { amps: formatNumberUpTo(kind.maxCurrentA, 1) })
              : null,
        }))
      : [
          {
            key: 'all',
            title: null,
            prices: pricing,
            restrictions: pricing.restrictions,
            // The prices are not AC-only at a station with AC and DC EVSEs, so the limit names AC.
            current:
              pricing.maxCurrentA != null
                ? t(pricing.chargingKind === 'ac' ? 'charger.maxCurrent' : 'charger.maxCurrentAc', {
                    amps: formatNumberUpTo(pricing.maxCurrentA, 1),
                  })
                : null,
          },
        ];
  // Free charging is one line, whatever the kinds are called.
  const free =
    others.length === 0 &&
    blocks.every((b) => priceRows(shownPrices(b.prices), format, grace, t).length === 0);
  if (free) {
    return (
      <div className="space-y-1 text-center">
        <p className="text-base text-muted-foreground">{t('charger.pricingFree')}</p>
        {blocks.length === 1 && (
          <Note text={blocks[0]?.current ?? null} testId="pricing-current-limit" />
        )}
      </div>
    );
  }
  // Each explanation stands once, under the first price it explains.
  const explained = new Set<string>();
  const rowsOf = (prices: Prices): PriceRow[] =>
    priceRows(prices, format, grace, t).map((row) => {
      if (row.hint == null) return row;
      if (explained.has(row.hint)) return { ...row, hint: null };
      explained.add(row.hint);
      return row;
    });
  const blockRows = blocks.map((block) => rowsOf(shownPrices(block.prices)));
  const next = pricing.nextPrices ?? [];
  const isEnergyStep = (other: OtherPrice): boolean =>
    other.restrictions?.energyThresholdKwh != null;
  const energySteps = others.filter(isEnergyStep);
  const periods = others.filter((other) => !isEnergyStep(other) && other.isNext !== true);
  const timed =
    next.length > 0 || [...blocks, ...others].some((b) => hasTimeOrDayRestriction(b.restrictions));
  // One tax note when every price has the same rate, else one under each.
  const rates = new Set(
    [...blocks.map((b) => b.prices), ...next, ...others].map((p) => Number(p.taxRate ?? 0)),
  );
  const sharedTax = rates.size === 1;
  const compact = (prices: Prices): PriceRow[] => priceRows(shownPrices(prices), format, grace, t);
  const ownTax = (taxRate: string | null): string | null =>
    sharedTax ? null : taxNote(taxRate, priceDisplay, t);
  const kindName = (kind: 'ac' | 'dc' | null): string | null =>
    kind == null ? null : t(kind === 'ac' ? 'charger.chargingKindAc' : 'charger.chargingKindDc');
  const label = (...parts: Array<string | null>): string =>
    parts.filter((p) => p != null).join(', ');
  const zone = pricing.timezone ?? null;
  const following = [
    ...next.map((n) => (
      <Period
        key={`next-${n.chargingKind ?? 'all'}`}
        testId="pricing-next"
        label={label(
          kindName(n.chargingKind),
          t('charger.price.from', { time: formatClockTime(n.startsAt, zone ?? 'UTC') }),
        )}
        rows={compact(n)}
        tax={ownTax(n.taxRate)}
      />
    )),
    ...energySteps.map((step, index) => (
      <Period
        key={`energy-${String(index)}`}
        testId="pricing-energy-step"
        label={label(kindName(step.chargingKind), formatRestrictions(step.restrictions, t))}
        rows={compact(step)}
        tax={ownTax(step.taxRate)}
      />
    )),
  ];
  // The short form is only shorter when there is something to leave for the button.
  const short = summary && next.length + others.length > 0;
  const hidden = periods.length + (short ? next.length + energySteps.length : 0);
  const showNow = !short || open;

  return (
    <CardSection className="space-y-3 text-left" data-testid="pricing">
      <p className="text-sm font-semibold">{t('charger.price.title')}</p>
      {blocks.map((block, index) =>
        showNow ? (
          <div key={block.key} className="space-y-1.5" data-testid={`pricing-${block.key}`}>
            {block.title != null && <p className="text-xs font-semibold">{block.title}</p>}
            <Condition label={formatRestrictions(block.restrictions, t)} />
            <PriceTable rows={blockRows[index] ?? []} />
            <Note text={ownTax(block.prices.taxRate)} />
            <Note
              text={block.current}
              testId={`pricing-current-limit${block.key === 'all' ? '' : `-${block.key}`}`}
            />
          </div>
        ) : (
          <Period
            key={block.key}
            testId={`pricing-${block.key}`}
            label={label(block.title, t('charger.price.now'))}
            rows={compact(block.prices)}
            tax={ownTax(block.prices.taxRate)}
          />
        ),
      )}
      {showNow && following.length > 0 && (
        <div className="space-y-2 border-t border-border pt-2">{following}</div>
      )}
      {hidden > 0 && (
        <div className="space-y-2">
          <DisclosureButton
            open={open}
            onOpenChange={setOpen}
            controls={regionId}
            className="flex items-center justify-between gap-2 rounded-lg border border-input px-3 text-left text-sm font-medium"
          >
            <span className="py-3">
              {open ? t('charger.price.showFewer') : t('charger.price.showAll', { count: hidden })}
            </span>
          </DisclosureButton>
          <div id={regionId} className="space-y-2" hidden={!open} data-testid="pricing-other-times">
            {open &&
              periods.map((period, index) => (
                <Period
                  key={index}
                  label={label(
                    kindName(period.chargingKind),
                    formatRestrictions(period.restrictions, t) ?? t('charger.price.allOtherTimes'),
                  )}
                  rows={compact(period)}
                  tax={ownTax(period.taxRate)}
                />
              ))}
          </div>
        </div>
      )}
      <div className="space-y-1">
        {sharedTax && <Note text={taxNote(blocks[0]?.prices.taxRate ?? null, priceDisplay, t)} />}
        {pricing.priceChangesDuringSession === true ? (
          <Note text={t('charger.priceChangesDuringSession')} />
        ) : (
          others.length + next.length > 0 && <Note text={t('charger.price.fixedAtStart')} />
        )}
        {timed && zone != null && <Note text={localTimeText(zone, t)} />}
        {holdCents != null && holdCents > 0 && (
          <Note
            testId="pricing-hold"
            text={t('guest.preAuthHold', { amount: formatCents(holdCents, pricing.currency) })}
          />
        )}
      </div>
    </CardSection>
  );
}

function Note({
  text,
  testId,
}: {
  text: string | null;
  testId?: string;
}): React.JSX.Element | null {
  if (text == null) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid={testId}>
      {text}
    </p>
  );
}

function Condition({ label }: { label: string | null }): React.JSX.Element | null {
  if (label == null) return null;
  return (
    <p className="flex items-center gap-1 text-xs text-muted-foreground">
      <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {label}
    </p>
  );
}
