// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/**
 * The timezone of a site in words: "Times are local time in New York". The city of the IANA
 * name; a zone without one (UTC) by its name.
 */
export function localTimeText(timezone: string, t: TFunction): string {
  const city = timezone.includes('/') && !timezone.startsWith('Etc/');
  return city
    ? t('charger.restrictionTimezone', {
        place: (timezone.split('/').at(-1) ?? timezone).replace(/_/g, ' '),
      })
    : t('charger.restrictionTimezoneUtc', { timezone: timezone.replace(/^Etc\//, '') });
}
