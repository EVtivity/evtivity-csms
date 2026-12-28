// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The time zones the forms offer, in one list for the CSMS, the portal and the mobile app. In North
// America people know their zone by its name, everywhere else by a city.

const TIMEZONES = [
  // UTC
  { value: 'UTC', city: 'UTC' },

  // Americas
  { value: 'America/St_Johns', city: 'St. Johns', region: true },
  { value: 'America/Halifax', city: 'Halifax', region: true },
  { value: 'America/New_York', city: 'New York', region: true },
  { value: 'America/Chicago', city: 'Chicago', region: true },
  { value: 'America/Denver', city: 'Denver', region: true },
  { value: 'America/Phoenix', city: 'Phoenix', region: true },
  { value: 'America/Los_Angeles', city: 'Los Angeles', region: true },
  { value: 'America/Anchorage', city: 'Anchorage', region: true },
  { value: 'Pacific/Honolulu', city: 'Honolulu', region: true },
  { value: 'America/Mexico_City', city: 'Mexico City' },
  { value: 'America/Bogota', city: 'Bogota' },
  { value: 'America/Lima', city: 'Lima' },
  { value: 'America/Caracas', city: 'Caracas' },
  { value: 'America/Santiago', city: 'Santiago' },
  { value: 'America/Argentina/Buenos_Aires', city: 'Buenos Aires' },
  { value: 'America/Sao_Paulo', city: 'Sao Paulo' },

  // Europe
  { value: 'Atlantic/Reykjavik', city: 'Reykjavik' },
  { value: 'Europe/London', city: 'London' },
  { value: 'Europe/Dublin', city: 'Dublin' },
  { value: 'Europe/Lisbon', city: 'Lisbon' },
  { value: 'Europe/Paris', city: 'Paris' },
  { value: 'Europe/Berlin', city: 'Berlin' },
  { value: 'Europe/Brussels', city: 'Brussels' },
  { value: 'Europe/Amsterdam', city: 'Amsterdam' },
  { value: 'Europe/Zurich', city: 'Zurich' },
  { value: 'Europe/Rome', city: 'Rome' },
  { value: 'Europe/Madrid', city: 'Madrid' },
  { value: 'Europe/Vienna', city: 'Vienna' },
  { value: 'Europe/Warsaw', city: 'Warsaw' },
  { value: 'Europe/Prague', city: 'Prague' },
  { value: 'Europe/Stockholm', city: 'Stockholm' },
  { value: 'Europe/Oslo', city: 'Oslo' },
  { value: 'Europe/Copenhagen', city: 'Copenhagen' },
  { value: 'Europe/Helsinki', city: 'Helsinki' },
  { value: 'Europe/Bucharest', city: 'Bucharest' },
  { value: 'Europe/Athens', city: 'Athens' },
  { value: 'Europe/Istanbul', city: 'Istanbul' },
  { value: 'Europe/Moscow', city: 'Moscow' },
  { value: 'Europe/Kyiv', city: 'Kyiv' },

  // Africa
  { value: 'Africa/Cairo', city: 'Cairo' },
  { value: 'Africa/Lagos', city: 'Lagos' },
  { value: 'Africa/Nairobi', city: 'Nairobi' },
  { value: 'Africa/Johannesburg', city: 'Johannesburg' },
  { value: 'Africa/Casablanca', city: 'Casablanca' },

  // Middle East
  { value: 'Asia/Dubai', city: 'Dubai' },
  { value: 'Asia/Riyadh', city: 'Riyadh' },
  { value: 'Asia/Tehran', city: 'Tehran' },
  { value: 'Asia/Jerusalem', city: 'Jerusalem' },

  // Asia
  { value: 'Asia/Karachi', city: 'Karachi' },
  { value: 'Asia/Kolkata', city: 'Kolkata' },
  { value: 'Asia/Dhaka', city: 'Dhaka' },
  { value: 'Asia/Bangkok', city: 'Bangkok' },
  { value: 'Asia/Jakarta', city: 'Jakarta' },
  { value: 'Asia/Singapore', city: 'Singapore' },
  { value: 'Asia/Kuala_Lumpur', city: 'Kuala Lumpur' },
  { value: 'Asia/Hong_Kong', city: 'Hong Kong' },
  { value: 'Asia/Shanghai', city: 'Shanghai' },
  { value: 'Asia/Taipei', city: 'Taipei' },
  { value: 'Asia/Seoul', city: 'Seoul' },
  { value: 'Asia/Tokyo', city: 'Tokyo' },

  // Oceania
  { value: 'Australia/Perth', city: 'Perth' },
  { value: 'Australia/Adelaide', city: 'Adelaide' },
  { value: 'Australia/Sydney', city: 'Sydney' },
  { value: 'Australia/Brisbane', city: 'Brisbane' },
  { value: 'Pacific/Auckland', city: 'Auckland' },
  { value: 'Pacific/Fiji', city: 'Fiji' },
] as const satisfies readonly { value: string; city: string; region?: true }[];

export interface TimezoneOption {
  value: string;
  label: string;
}

/** The name of a zone in a language, such as "Eastern Time" or "Nordamerikanische Ostküstenzeit". */
function zoneName(timeZone: string, language: string): string | null {
  try {
    const name = new Intl.DateTimeFormat(language, { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(new Date(0))
      .find((part) => part.type === 'timeZoneName')?.value;
    return name ?? null;
  } catch {
    // fail-open: an engine without this name (some phones), the city says enough
    return null;
  }
}

/** The label of a zone in the reader's language. One outside the list reads as its own name. */
export function timezoneLabel(value: string, language: string): string {
  const zone = TIMEZONES.find((z) => z.value === value);
  if (zone == null) return value;
  const name = 'region' in zone ? zoneName(value, language) : null;
  return name == null ? zone.city : `${name} (${zone.city})`;
}

/**
 * The list for a form. A stored zone that is not in it (set through the API) comes first, so the
 * form never changes it unseen.
 */
export function timezoneOptions(language: string, stored = ''): TimezoneOption[] {
  const listed = TIMEZONES.map((z) => ({
    value: z.value,
    label: timezoneLabel(z.value, language),
  }));
  return stored === '' || listed.some((o) => o.value === stored)
    ? listed
    : [{ value: stored, label: stored }, ...listed];
}
