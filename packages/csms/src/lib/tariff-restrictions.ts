// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MONTH_DAY_PATTERN } from '@evtivity/lib/calendar-date';
import { useTranslation } from 'react-i18next';

export interface TariffRestrictions {
  timeRange?: { startTime: string; endTime: string };
  daysOfWeek?: number[];
  dateRange?: { startDate: string; endDate: string };
  holidays?: boolean;
  energyThresholdKwh?: number;
}

export const RESTRICTION_TYPES = [
  'default',
  'time',
  'dayTime',
  'seasonal',
  'holiday',
  'energy',
] as const;

export type RestrictionType = (typeof RESTRICTION_TYPES)[number];

export function isRestrictionType(value: string): value is RestrictionType {
  return (RESTRICTION_TYPES as readonly string[]).includes(value);
}

export interface RestrictionLabels {
  none: string;
  holiday: string;
  allDay: string;
  notAvailable: string;
  /** Day names indexed Sunday (0) to Saturday (6). */
  dayNames: readonly string[];
  energyAbove: (kwh: number) => string;
}

export interface RestrictionFields {
  startTime: string;
  endTime: string;
  allDay: boolean;
  days: number[];
  startDate: string;
  endDate: string;
  thresholdKwh: string;
}

/** The translation key of the error of each incomplete or invalid field. */
export type RestrictionErrors = Partial<
  Record<
    'startTime' | 'endTime' | 'days' | 'startDate' | 'endDate' | 'thresholdKwh',
    | 'validation.required'
    | 'validation.dayRequired'
    | 'validation.timeFormat'
    | 'validation.aboveZero'
    | 'validation.timesDiffer'
    | 'validation.monthDayFormat'
    | 'validation.dayMissing'
  >
>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** MM-DD with a month that exists. */
const MONTH_AND_NUMBER = /^(0[1-9]|1[0-2])-\d{2}$/;

/** The fields a tariff type still needs before the tariff can be saved. */
export function restrictionErrors(
  type: RestrictionType,
  fields: RestrictionFields,
): RestrictionErrors {
  const errors: RestrictionErrors = {};
  const checkTime = (key: 'startTime' | 'endTime'): void => {
    const value = fields[key].trim();
    if (value === '') errors[key] = 'validation.required';
    else if (!TIME.test(value)) errors[key] = 'validation.timeFormat';
  };
  const checkDay = (key: 'startDate' | 'endDate'): void => {
    const value = fields[key].trim();
    if (value === '') errors[key] = 'validation.required';
    else if (!MONTH_DAY_PATTERN.test(value)) {
      // 02-30 names a month and a day it does not have, 31-05 is the wrong way round.
      errors[key] = MONTH_AND_NUMBER.test(value)
        ? 'validation.dayMissing'
        : 'validation.monthDayFormat';
    }
  };
  if (type === 'time' || (type === 'dayTime' && !fields.allDay)) {
    checkTime('startTime');
    checkTime('endTime');
    // The API takes no window that ends when it starts.
    if (errors.startTime == null && errors.endTime == null && fields.startTime === fields.endTime) {
      errors.endTime = 'validation.timesDiffer';
    }
  }
  if (type === 'dayTime' && fields.days.length === 0) errors.days = 'validation.dayRequired';
  if (type === 'seasonal') {
    checkDay('startDate');
    checkDay('endDate');
  }
  if (type === 'energy') {
    const value = fields.thresholdKwh.trim();
    if (value === '') errors.thresholdKwh = 'validation.required';
    else if (!(Number(value) > 0)) errors.thresholdKwh = 'validation.aboveZero';
  }
  return errors;
}

export const EMPTY_RESTRICTION_FIELDS: RestrictionFields = Object.freeze({
  startTime: '',
  endTime: '',
  allDay: false,
  days: [],
  startDate: '',
  endDate: '',
  thresholdKwh: '',
});

/** The form fields of a stored restriction. */
export function restrictionFieldsOf(restrictions: TariffRestrictions | null): RestrictionFields {
  const type = deriveRestrictionType(restrictions);
  const timed = type === 'time' || type === 'dayTime';
  return {
    startTime: timed ? (restrictions?.timeRange?.startTime ?? '') : '',
    endTime: timed ? (restrictions?.timeRange?.endTime ?? '') : '',
    allDay: type === 'dayTime' && restrictions?.timeRange == null,
    days: type === 'dayTime' ? (restrictions?.daysOfWeek ?? []) : [],
    startDate: type === 'seasonal' ? (restrictions?.dateRange?.startDate ?? '') : '',
    endDate: type === 'seasonal' ? (restrictions?.dateRange?.endDate ?? '') : '',
    thresholdKwh:
      type === 'energy' && restrictions?.energyThresholdKwh != null
        ? String(restrictions.energyThresholdKwh)
        : '',
  };
}

export function deriveRestrictionType(restrictions: TariffRestrictions | null): RestrictionType {
  if (restrictions == null) return 'default';
  if (restrictions.energyThresholdKwh != null) return 'energy';
  if (restrictions.holidays === true) return 'holiday';
  if (restrictions.dateRange != null) return 'seasonal';
  if (restrictions.daysOfWeek != null) return 'dayTime';
  if (restrictions.timeRange != null) return 'time';
  return 'default';
}

/**
 * Restrictions sent to the API for the chosen tariff type. Days without a time
 * range (all day) send `daysOfWeek` only. The API derives the default flag.
 */
export function buildRestrictions(
  type: RestrictionType,
  fields: RestrictionFields,
): TariffRestrictions | null {
  switch (type) {
    case 'default':
      return null;
    case 'time':
      return { timeRange: { startTime: fields.startTime, endTime: fields.endTime } };
    case 'dayTime':
      return fields.allDay
        ? { daysOfWeek: fields.days }
        : {
            daysOfWeek: fields.days,
            timeRange: { startTime: fields.startTime, endTime: fields.endTime },
          };
    case 'seasonal':
      return { dateRange: { startDate: fields.startDate.trim(), endDate: fields.endDate.trim() } };
    case 'holiday':
      return { holidays: true };
    case 'energy':
      return { energyThresholdKwh: parseFloat(fields.thresholdKwh) };
  }
}

export function formatRestrictionSummary(
  restrictions: TariffRestrictions | null,
  labels: RestrictionLabels,
): string {
  if (restrictions == null) return labels.none;
  if (restrictions.energyThresholdKwh != null) {
    return labels.energyAbove(restrictions.energyThresholdKwh);
  }
  if (restrictions.holidays === true) return labels.holiday;
  if (restrictions.dateRange != null) {
    return `${restrictions.dateRange.startDate} - ${restrictions.dateRange.endDate}`;
  }
  const parts: string[] = [];
  if (restrictions.daysOfWeek != null) {
    const names = [...restrictions.daysOfWeek]
      .sort((a, b) => a - b)
      .map((d) => labels.dayNames[d])
      .filter((s): s is string => s != null);
    if (names.length > 0) parts.push(names.join(', '));
  }
  if (restrictions.timeRange != null) {
    parts.push(`${restrictions.timeRange.startTime} - ${restrictions.timeRange.endTime}`);
  } else if (restrictions.daysOfWeek != null) {
    parts.push(labels.allDay);
  }
  return parts.length > 0 ? parts.join(' ') : labels.notAvailable;
}

/** Translated labels for `formatRestrictionSummary`. */
export function useRestrictionLabels(): RestrictionLabels {
  const { t } = useTranslation();
  return {
    none: t('pricing.noRestrictions'),
    holiday: t('pricing.holiday'),
    allDay: t('pricing.allDay'),
    notAvailable: t('common.na'),
    dayNames: [
      t('pricing.sunday'),
      t('pricing.monday'),
      t('pricing.tuesday'),
      t('pricing.wednesday'),
      t('pricing.thursday'),
      t('pricing.friday'),
      t('pricing.saturday'),
    ],
    energyAbove: (kwh) => t('pricing.aboveKwh', { kwh }),
  };
}
