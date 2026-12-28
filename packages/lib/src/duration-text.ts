// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// How long something took, as every page, invoice, station display and the app writes it.

interface Units {
  hours: string;
  minutes: string;
  seconds: string;
  between: string;
}

const ENGLISH: Units = { hours: 'h', minutes: 'm', seconds: 's', between: ' ' };

/** Own words: the unit names of a runtime change between its versions. */
const UNITS: Readonly<Record<string, Units>> = {
  en: ENGLISH,
  de: { hours: ' Std.', minutes: ' Min.', seconds: ' Sek.', between: ' ' },
  es: { hours: ' h', minutes: ' min', seconds: ' s', between: ' ' },
  zh: { hours: '小时', minutes: '分钟', seconds: '秒', between: '' },
  'zh-TW': { hours: '小時', minutes: '分鐘', seconds: '秒', between: '' },
};

function unitsOf(language: string): Units {
  return UNITS[language] ?? UNITS[language.split('-')[0] ?? ''] ?? ENGLISH;
}

/** Whole minutes: "45m", "1h 5m" (en), "1 Std. 5 Min." (de). */
export function minutesText(totalMinutes: number, language: string): string {
  const units = unitsOf(language);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = `${String(totalMinutes % 60)}${units.minutes}`;
  return hours > 0 ? `${String(hours)}${units.hours}${units.between}${minutes}` : minutes;
}

/** A running clock: with seconds in the first hour ("4m 12s"), then as `minutesText`. */
export function runningText(totalSeconds: number, language: string): string {
  const seconds = Math.floor(totalSeconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return minutesText(minutes, language);
  const units = unitsOf(language);
  return `${minutesText(minutes, language)}${units.between}${secondsText(seconds % 60, language)}`;
}

export function secondsText(seconds: number, language: string): string {
  return `${String(seconds)}${unitsOf(language).seconds}`;
}

/** The minutes between two times, to the nearest one; null without both or when they are reversed. */
export function minutesBetween(
  start: string | Date | null | undefined,
  end: string | Date | null | undefined,
): number | null {
  if (start == null || end == null) return null;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return ms >= 0 ? Math.round(ms / 60_000) : null;
}
