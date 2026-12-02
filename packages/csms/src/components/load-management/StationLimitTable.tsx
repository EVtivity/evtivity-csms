// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatNumberUpTo } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import type { StationLimitView } from './evse-limit-text';
import { ChargingProfileDialog } from './ChargingProfileDialog';

/**
 * The limit of a station held by one station limit: the heading, then a
 * one-row table like the EVSE table.
 */
export function StationLimitTable({ limit }: { limit: StationLimitView }): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const [viewProfile, setViewProfile] = useState<{
    evseNumber: number;
    profileId: number;
    profile: Record<string, unknown>;
  } | null>(null);
  const kwText = `${formatNumberUpTo(limit.allocatedKw, 1)} kW`;
  const inAmps = limit.rateUnit === 'A' && limit.limitA != null;
  const limitText =
    inAmps && limit.limitA != null ? `${kwText} (${formatNumberUpTo(limit.limitA, 1)} A)` : kwText;
  return (
    <>
      <Separator className="mb-4" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-4">
        <h3 className="text-2xl font-semibold leading-none tracking-tight">
          {t('loadManagement.stationLimitProfiles')}
        </h3>
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader className="bg-muted">
            <TableRow>
              <TableHead>{t('loadManagement.limit')}</TableHead>
              <TableHead>{t('loadManagement.lastSent')}</TableHead>
              <TableHead>{t('loadManagement.profile')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>{limitText}</TableCell>
              <TableCell className="text-muted-foreground">
                {limit.limitAt != null ? formatDateTime(limit.limitAt, timezone) : t('common.na')}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  <span className="text-muted-foreground">{limit.profileId}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => {
                      setViewProfile({
                        evseNumber: 0,
                        profileId: limit.profileId,
                        profile: limit.profile,
                      });
                    }}
                    aria-label={t('loadManagement.viewProfileFor', {
                      target: t('loadManagement.stationLimit'),
                    })}
                    title={t('loadManagement.viewProfileFor', {
                      target: t('loadManagement.stationLimit'),
                    })}
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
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
