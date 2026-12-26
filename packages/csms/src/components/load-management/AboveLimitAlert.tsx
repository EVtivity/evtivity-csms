// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import type { StationLimitIssue } from '@evtivity/load-rules/station-limit-status';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** The destructive alert naming every station that draws more than the limit it accepted. */
export function AboveLimitAlert({
  stations,
}: {
  stations: readonly { stationId: string; limitStatus?: StationLimitIssue[] }[];
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation();
  const collator = new Intl.Collator(i18n.language, { numeric: true, sensitivity: 'base' });
  const ids = stations
    .filter((s) => s.limitStatus?.some((issue) => issue.state === 'above_limit') === true)
    .map((s) => s.stationId)
    .sort((a, b) => collator.compare(a, b));
  if (ids.length === 0) return null;
  return (
    <Alert variant="destructive" className="items-start" data-testid="above-limit">
      <AlertCircle className="mt-0.5" />
      <div className="min-w-0 space-y-3">
        <div className="space-y-1">
          <AlertTitle>{t('loadManagement.aboveLimitTitle')}</AlertTitle>
          <AlertDescription>{t('loadManagement.aboveLimitLead')}</AlertDescription>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="above-limit-stations">
          {ids.map((id) => (
            <li key={id} className="wrap-anywhere">
              {id}
            </li>
          ))}
        </ul>
      </div>
    </Alert>
  );
}
