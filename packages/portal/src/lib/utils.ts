// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { minutesBetween, minutesText } from '@evtivity/lib/duration-text';
import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  formatCurrencyAmount,
  formatFlatPrice as formatLocaleFlatPrice,
  formatUnitPrice as formatLocaleUnitPrice,
} from '@evtivity/lib/currency';
import { formatNumber as formatLocaleNumber, resolveLocale } from '@evtivity/lib/number';
import {
  CONNECTOR_CURRENT_AMPS_DECIMALS,
  CONNECTOR_POWER_KW_DECIMALS,
} from '@evtivity/lib/connector-power';
import { formatTaxRatePercent } from '@evtivity/lib/price-display';
import { formatDateTime, formatDate as formatCalendarDate } from '@evtivity/lib/timezone';
import i18next from 'i18next';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * The selected UI language, which drives number, currency and date formatting. Read
 * from the global i18next instance that @/i18n initializes; falls back to "en"
 * before initialization (e.g. in unit tests).
 */
export function uiLocale(): string {
  return i18next.isInitialized ? i18next.language : 'en';
}

/** Format a number for display with fixed fraction digits in the UI language. */
export function formatNumber(value: number, fractionDigits: number): string {
  return formatLocaleNumber(value, uiLocale(), fractionDigits);
}

/**
 * Format a number in the UI language with at most `maxFractionDigits` decimals and
 * no trailing zeros, e.g. 11.5 as "11.5" (en) or "11,5" (de), and 22 as "22".
 */
export function formatNumberUpTo(value: number, maxFractionDigits: number): string {
  return new Intl.NumberFormat(resolveLocale(uiLocale()), {
    maximumFractionDigits: maxFractionDigits,
  }).format(value);
}

/** A percent value with up to `digits` decimals as the UI language writes it: "80%", "80 %". */
export function formatPercentUpTo(value: number, digits: number): string {
  return new Intl.NumberFormat(resolveLocale(uiLocale()), {
    style: 'percent',
    maximumFractionDigits: digits,
  }).format(value / 100);
}

/** Connector maximum power in kW in the UI language, at most 2 decimals. */
export function formatConnectorPowerKw(value: number): string {
  return formatNumberUpTo(value, CONNECTOR_POWER_KW_DECIMALS);
}

/** Connector maximum current in A in the UI language, at most 1 decimal. */
export function formatConnectorCurrentAmps(value: number): string {
  return formatNumberUpTo(value, CONNECTOR_CURRENT_AMPS_DECIMALS);
}

export function formatCents(cents: number | null | undefined, currency: string): string {
  if (cents == null) return '-';
  return formatCurrencyAmount(cents, currency, uiLocale());
}

/**
 * Format a unit price in major units (e.g. a tariff rate of 0.2561 per kWh) as
 * currency with 2 to 4 fraction digits, so rates finer than a cent stay exact.
 */
export function formatUnitPrice(amount: number, currency: string): string {
  return formatLocaleUnitPrice(amount, currency, uiLocale());
}

/** Format a flat amount in major units (a session fee) as money, rounded to the cent. */
export function formatFlatPrice(amount: number, currency: string): string {
  return formatLocaleFlatPrice(amount, currency, uiLocale());
}

/** Format a tax rate (0.19) as a percentage number in the UI language without trailing zeros (19). */
export function formatTaxPercent(taxRate: number): string {
  return formatTaxRatePercent(taxRate, uiLocale());
}

export function formatEnergy(wh: string | number | null | undefined): string {
  if (wh == null) return '-';
  const value = typeof wh === 'string' ? parseFloat(wh) : wh;
  return `${formatNumber(value / 1000, 2)} kWh`;
}

/**
 * Format date and time without seconds in the UI language, e.g. "Mar 5, 2026, 9:04 AM"
 * (en) or "05.03.2026, 09:04" (de). Without a time zone the browser's is used.
 */
export function formatDate(date: string | Date | null | undefined, timezone?: string): string {
  if (date == null) return '-';
  return formatDateTime(
    date,
    timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    { dateStyle: 'medium', timeStyle: 'short' },
    uiLocale(),
  );
}

/**
 * Format a day in the UI language, e.g. "Mar 5, 2026" (en) or "05.03.2026" (de). A calendar
 * date ("2026-03-05", an invoice period) is shown as written, whatever the time zone.
 */
export function formatDay(date: string | Date | null | undefined, timezone?: string): string {
  if (date == null) return '-';
  const calendarDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
  return formatCalendarDate(
    date,
    calendarDate ? 'UTC' : (timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone),
    undefined,
    uiLocale(),
  );
}

/** A day of every year ("11-15", a season's start) in the UI language: "Nov 15", "15. Nov.". */
export function formatMonthDay(monthDay: string): string {
  const [month, day] = monthDay.split('-').map(Number);
  if (month == null || day == null || !(month >= 1) || !(day >= 1)) return monthDay;
  return (
    new Intl.DateTimeFormat(uiLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' })
      // A leap year, so February 29 exists.
      .format(new Date(Date.UTC(2024, month - 1, day)))
  );
}

/** Format a clock time in the UI language and time zone, e.g. "3:05 PM" (en) or "15:05" (de). */
export function formatClockTime(date: string | Date | number, timezone: string): string {
  return formatDateTime(
    typeof date === 'number' ? new Date(date) : date,
    timezone,
    { timeStyle: 'short' },
    uiLocale(),
  );
}

export function formatDuration(
  startedAt: string | Date | null | undefined,
  endedAt: string | Date | null | undefined,
): string {
  const minutes = minutesBetween(startedAt, endedAt);
  return minutes == null ? '-' : minutesText(minutes, uiLocale());
}

export const KM_PER_MILE = 1.60934;

export function formatDistance(
  energyWh: string | number | null | undefined,
  efficiencyMiPerKwh: number,
  unit: 'miles' | 'km' = 'miles',
): string {
  if (energyWh == null) return '-';
  const wh = typeof energyWh === 'string' ? parseFloat(energyWh) : energyWh;
  if (isNaN(wh)) return '-';
  const miles = (wh / 1000) * efficiencyMiPerKwh;
  // The unit in the UI language: "12 miles", "12 Meilen", "12 km".
  return new Intl.NumberFormat(resolveLocale(uiLocale()), {
    style: 'unit',
    unit: unit === 'km' ? 'kilometer' : 'mile',
    unitDisplay: unit === 'km' ? 'short' : 'long',
    maximumFractionDigits: 0,
  }).format(unit === 'km' ? miles * KM_PER_MILE : miles);
}

/**
 * The number of a distance to a station in the driver's unit, with up to one decimal. The
 * caller adds the translated unit.
 */
export function formatStationDistance(km: number, unit: 'miles' | 'km'): string {
  return formatNumberUpTo(unit === 'km' ? km : km / KM_PER_MILE, 1);
}

export function formatMonthYear(date: Date): string {
  return date.toLocaleDateString(uiLocale(), { month: 'long', year: 'numeric' }).toUpperCase();
}
