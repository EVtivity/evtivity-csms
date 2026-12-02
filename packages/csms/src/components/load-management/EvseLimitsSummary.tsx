// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { formatNumberUpTo } from '@/lib/formatting';
import type { EvseLimitsSummaryValue } from './evse-limit-text';

/**
 * The Total / Max summary of a unit box row: the box name on the left and one
 * line on the right, "Total 0 / Max 32 A / 0 % Used" (owner request 2026-12-02).
 */
export function EvseLimitsSummary({
  summary,
  title,
}: {
  summary: EvseLimitsSummaryValue;
  /** What the summary is of (a unit box name), on the left of the figures. */
  title?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { total, max, unit } = summary;
  const figures = t('loadManagement.evseLimitsSummary', {
    total: formatNumberUpTo(total, 1),
    max: formatNumberUpTo(max, 1),
    unit,
  });
  const used = t('loadManagement.evseLimitsSummaryUsed', {
    percent: max > 0 ? Math.round((total / max) * 100) : 0,
  });
  return (
    <div
      className="flex w-full flex-wrap items-start justify-between gap-2"
      data-testid="evse-limits-summary-row"
    >
      <div className="min-w-0">{title}</div>
      <p
        className="ml-auto text-right text-xs text-muted-foreground"
        data-testid="evse-limits-summary-figures"
      >
        {`${figures} / ${used}`}
      </p>
    </div>
  );
}
