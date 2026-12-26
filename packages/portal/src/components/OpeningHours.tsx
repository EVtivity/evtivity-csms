// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Clock } from 'lucide-react';
import { formatClockTime } from '@/lib/utils';

/** Hours that name no closing time. */
const ALWAYS_OPEN = /24\s*\/\s*7/;

/**
 * The opening hours of a site. They are free text of the operator, so the page cannot tell
 * whether the site is closed: before a start it shows the time there beside them.
 */
export function OpeningHours({
  hours,
  timezone,
  beforeStart,
}: {
  hours: string | null | undefined;
  timezone: string | null | undefined;
  beforeStart: boolean;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (hours == null || hours === '') return null;
  return (
    <div
      className="flex items-start gap-2 text-left text-sm text-muted-foreground"
      data-testid="charger-hours"
    >
      <Clock className="h-4 w-4 mt-0.5 shrink-0" />
      <div>
        <p>{t('location.hoursOfOperation')}</p>
        <p className="whitespace-pre-line">{hours}</p>
        {beforeStart && timezone != null && !ALWAYS_OPEN.test(hours) && (
          <p data-testid="charger-hours-now">
            {t('charger.timeAtSite', { time: formatClockTime(Date.now(), timezone) })}
          </p>
        )}
      </div>
    </div>
  );
}
