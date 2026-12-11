// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Separator } from '@/components/ui/separator';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import {
  evseLimitValueText,
  type EvseLimitView,
  type EvseLimitsSummaryValue,
} from './evse-limit-text';
import { EvseLimitsSummary } from './EvseLimitsSummary';
import { ChargingProfileDialog } from './ChargingProfileDialog';
import { HelpTip } from '@/components/ui/help-tip';

/** Columns of the EVSE limit table: EVSE, Sent Limit, Reason, Last Sent, Profile. */
const COLUMNS = 5;

/** One unit of a station with units: its EVSE rows sit under a row with its name. */
export interface EvseLimitsUnitGroup {
  unitId: string;
  name: string;
  /** The unit's Total / Max against its fuse rating; null: none. */
  summary: EvseLimitsSummaryValue | null;
}

/**
 * The per-EVSE limit profiles of a station: a Total / Max card, then one row
 * per EVSE with its limit, when it was sent and its profile, grouped by unit
 * when the station has units, or the note when no limit is sent.
 */
export function EvseLimitsTable({
  limits,
  emptyNote,
  units,
}: {
  limits: readonly EvseLimitView[];
  /** The note instead of the table while no limit is sent; null: render nothing. */
  emptyNote?: string | null;
  /** The units of the station, in order: the rows group under them. */
  units?: readonly EvseLimitsUnitGroup[] | null;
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
  const profileCell = (l: EvseLimitView): React.JSX.Element => {
    const profileId = l.profileId;
    const profile = l.profile;
    if (profileId == null || profile == null) {
      return <span className="text-muted-foreground">{t('common.na')}</span>;
    }
    const label = t('loadManagement.viewProfileFor', {
      target: `${t('loadManagement.evse')} ${String(l.evseNumber)}`,
    });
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
          aria-label={label}
          title={label}
        >
          <Eye className="h-4 w-4" />
        </Button>
      </div>
    );
  };
  // Charging EVSEs first, then the idle EVSEs with their defaults.
  const ordered = (rows: readonly EvseLimitView[]): EvseLimitView[] => [
    ...rows.filter((l) => l.idle !== true),
    ...rows.filter((l) => l.idle === true),
  ];
  const row = (l: EvseLimitView): React.JSX.Element => (
    <TableRow key={l.evseNumber} data-testid={`evse-limit-row-${String(l.evseNumber)}`}>
      <TableCell>{l.evseNumber}</TableCell>
      <TableCell className={l.idle === true ? 'text-muted-foreground' : undefined}>
        {evseLimitValueText(l, t)}
      </TableCell>
      <TableCell className="text-muted-foreground">
        {l.idle === true
          ? t('loadManagement.evseLimitIdleReason')
          : l.reason != null
            ? t(`loadManagement.reasons.${l.reason}`, { defaultValue: l.reason })
            : t('common.na')}
        {l.awaitingReading === true && (
          <span
            className="block"
            data-testid={`evse-limit-awaiting-reading-${String(l.evseNumber)}`}
          >
            {t('loadManagement.limitStatus.waiting_for_reading.label')}
          </span>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">
        {l.limitAt != null ? formatDateTime(l.limitAt, timezone) : t('common.na')}
      </TableCell>
      <TableCell>{profileCell(l)}</TableCell>
    </TableRow>
  );
  // One full-width row per box: the name on the left, its Total / Max on the right, the bar
  // below; the EVSE rows of the box follow as normal table rows.
  const unitHeading = (key: string, unit: EvseLimitsUnitGroup | null): React.JSX.Element => {
    const title = (
      <span className="font-medium" data-testid={`evse-limit-unit-heading-${key}`}>
        {unit?.name ?? t('loadManagement.evsesWithoutUnit')}
      </span>
    );
    if (unit?.summary != null) {
      return <EvseLimitsSummary summary={unit.summary} title={title} />;
    }
    return title;
  };
  const groups: { key: string; unit: EvseLimitsUnitGroup | null; rows: EvseLimitView[] }[] | null =
    units != null && units.length > 0
      ? [
          ...units.map((u) => ({
            key: u.unitId,
            unit: u,
            rows: ordered(limits.filter((l) => l.unitId === u.unitId)),
          })),
          {
            key: 'none',
            unit: null,
            rows: ordered(
              limits.filter((l) => l.unitId == null || !units.some((u) => u.unitId === l.unitId)),
            ),
          },
        ].filter((g) => g.rows.length > 0)
      : null;
  return (
    <>
      <Separator className="mb-4" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-4">
        <h3 className="text-2xl font-semibold leading-none tracking-tight">
          {t('loadManagement.evseLimitProfiles')}
        </h3>
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader className="bg-muted">
            <TableRow>
              <TableHead>{t('loadManagement.evse')}</TableHead>
              <TableHead>
                <HelpTip
                  content={t('loadManagement.evseLimitHint')}
                  label={t('loadManagement.helpFor', { label: t('loadManagement.limit') })}
                >
                  {t('loadManagement.limit')}
                </HelpTip>
              </TableHead>
              <TableHead>{t('loadManagement.evseLimitReason')}</TableHead>
              <TableHead>{t('loadManagement.lastSent')}</TableHead>
              <TableHead>{t('loadManagement.profile')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups == null
              ? ordered(limits).map(row)
              : groups.map((g) => (
                  <Fragment key={g.key}>
                    <TableRow className="bg-muted/50" data-testid={`evse-limit-unit-${g.key}`}>
                      <TableCell colSpan={COLUMNS} className="whitespace-normal py-2">
                        {unitHeading(g.key, g.unit)}
                      </TableCell>
                    </TableRow>
                    {g.rows.map(row)}
                  </Fragment>
                ))}
          </TableBody>
        </Table>
      </div>
      <ChargingProfileDialog
        value={viewProfile}
        onClose={() => {
          setViewProfile(null);
        }}
      />
    </>
  );
}
