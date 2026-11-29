// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, HelpCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip } from '@/components/ui/tooltip';
import { Separator } from '@/components/ui/separator';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import {
  evseLimitValueText,
  type EvseLimitView,
  type EvseLimitsSummaryValue,
} from './evse-limit-text';
import { EvseLimitsSummary } from './EvseLimitsSummary';
import { ChargingProfileDialog } from './ChargingProfileDialog';

/**
 * The per-EVSE limits of a station or a unit box: a Total / Max card, then
 * one row per EVSE with its limit and its status, or the note when no limit
 * is sent.
 */
export function EvseLimitsTable({
  limits,
  summary,
  emptyNote,
}: {
  limits: readonly EvseLimitView[];
  /** The Total / Max callout above the table; null: none. */
  summary?: EvseLimitsSummaryValue | null;
  /** The note instead of the table while no limit is sent; null: render nothing. */
  emptyNote?: string | null;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const [viewProfile, setViewProfile] = useState<{
    evseNumber: number;
    profileId: number;
    profile: Record<string, unknown>;
  } | null>(null);
  if (limits.length === 0) {
    return emptyNote != null ? <p className="text-sm text-muted-foreground">{emptyNote}</p> : null;
  }
  const charging = limits.filter((l) => l.idle !== true);
  const idle = limits.filter((l) => l.idle === true);
  const profileCell = (l: EvseLimitView): React.JSX.Element => {
    const profileId = l.profileId;
    const profile = l.profile;
    if (profileId == null || profile == null) {
      return <span className="text-muted-foreground">{t('common.na')}</span>;
    }
    return (
      <div className="flex items-center gap-1">
        <span className="text-muted-foreground">{profileId}</span>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => {
            setViewProfile({
              evseNumber: l.evseNumber,
              profileId,
              profile,
            });
          }}
          aria-label={t('common.view')}
        >
          <Eye className="h-4 w-4" />
        </Button>
      </div>
    );
  };
  return (
    <>
      <Separator className="mb-4" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-4">
        <p className="text-2xl font-semibold leading-none tracking-tight">
          {t('loadManagement.evseLimits')}
        </p>
        {summary != null && <EvseLimitsSummary {...summary} />}
      </div>
      <Table>
        <TableHeader className="bg-muted">
          <TableRow>
            <TableHead>{t('loadManagement.evse')}</TableHead>
            <TableHead>
              <span className="inline-flex items-center gap-1.5">
                {t('loadManagement.limit')}
                <Tooltip content={t('loadManagement.limitUnitHint')} side="top">
                  <span
                    tabIndex={0}
                    className="rounded-sm text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <HelpCircle className="h-3.5 w-3.5" />
                  </span>
                </Tooltip>
              </span>
            </TableHead>
            <TableHead>{t('loadManagement.lastReceived')}</TableHead>
            <TableHead>{t('loadManagement.profile')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {charging.map((l) => (
            <TableRow key={l.evseNumber}>
              <TableCell>{l.evseNumber}</TableCell>
              <TableCell>{evseLimitValueText(l, t)}</TableCell>
              <TableCell className="text-muted-foreground">
                {l.limitAt != null ? formatDateTime(l.limitAt, timezone) : t('common.na')}
              </TableCell>
              <TableCell>{profileCell(l)}</TableCell>
            </TableRow>
          ))}
          {idle.map((l) => (
            <TableRow key={l.evseNumber}>
              <TableCell>{l.evseNumber}</TableCell>
              <TableCell className="text-muted-foreground">{evseLimitValueText(l, t)}</TableCell>
              <TableCell className="text-muted-foreground">
                {l.limitAt != null ? formatDateTime(l.limitAt, timezone) : t('common.na')}
              </TableCell>
              <TableCell>{profileCell(l)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ChargingProfileDialog
        value={viewProfile}
        onClose={() => {
          setViewProfile(null);
        }}
      />
    </>
  );
}
