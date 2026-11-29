// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { HelpCircle } from 'lucide-react';
import { Tooltip } from '@/components/ui/tooltip';
import { formatNumberUpTo } from '@/lib/formatting';
import type { EvseLimitsSummaryValue } from './evse-limit-text';

/**
 * The Total / Max card above an EVSE table, shared by unit boxes and
 * stations: a quarter of the width on desktop, full width on phones, with
 * the percent of the bound in use muted under the figures and a tooltip on
 * Max that explains the calculation.
 */
export function EvseLimitsSummary({
  total,
  max,
  unit,
  maxHint,
}: EvseLimitsSummaryValue): React.JSX.Element | null {
  const { t } = useTranslation();
  if (max <= 0) return null;
  return (
    <div
      className="w-full rounded-lg border bg-muted p-3 shadow-xs sm:w-1/4"
      data-testid="evse-limits-summary"
    >
      <p className="flex items-center gap-1 text-sm">
        <span>
          {t('loadManagement.evseLimitsSummary', {
            total: formatNumberUpTo(total, 1),
            max: formatNumberUpTo(max, 1),
            unit,
          })}
        </span>
        <Tooltip content={t(maxHint)} side="top">
          <span
            tabIndex={0}
            className="rounded-sm text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </span>
        </Tooltip>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t('loadManagement.evseLimitsSummaryUsed', {
          percent: Math.round((total / max) * 100),
        })}
      </p>
    </div>
  );
}
