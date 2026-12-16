// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/content-state';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useHasPermission } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import {
  lastSimChange,
  maskIccid,
  type StationSimHistoryItem,
} from '@/components/sim/sim-connectivity';
import { attachmentSourceKey, detachReasonKey } from '@/components/sims/sim-detail';

interface SimChangedNoticeProps {
  history: readonly StationSimHistoryItem[];
  /** The ICCID the station holds now, for a change no attachment followed yet. */
  iccid: string | null;
  timezone: string;
}

/** The station reported another SIM: the old and the new one, ICCIDs masked. */
export function SimChangedNotice({
  history,
  iccid,
  timezone,
}: SimChangedNoticeProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const change = lastSimChange(history);
  if (change == null) return null;
  const next = change.to?.iccid ?? iccid;
  return (
    <Alert variant="info" data-testid="sim-changed-notice">
      <Info className="h-4 w-4" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <AlertTitle>{t('stations.sim.changed.title')}</AlertTitle>
        <AlertDescription>
          {t('stations.sim.changed.text', {
            from: maskIccid(change.from.iccid),
            to: next != null ? maskIccid(next) : t('common.na'),
            time: formatDateTime(change.from.detachedAt ?? change.from.attachedAt, timezone),
          })}
          {change.to != null && !change.to.confirmed
            ? ` ${t('stations.sim.changed.unconfirmed')}`
            : ''}
        </AlertDescription>
      </div>
    </Alert>
  );
}

interface StationSimHistoryProps {
  history: readonly StationSimHistoryItem[];
  timezone: string;
}

/** The station's SIM attachments: SIM, from, to, reason and source, newest first. */
export function StationSimHistory({
  history,
  timezone,
}: StationSimHistoryProps): React.JSX.Element {
  const { t } = useTranslation();
  const canReadSims = useHasPermission('sims:read');
  return (
    <TabPanel data-testid="station-sim-history" title={t('stations.sim.history.title')}>
      {history.length === 0 ? (
        <EmptyState title={t('stations.sim.history.empty')} />
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('stations.sim.history.columns.sim')}</TableHead>
                <TableHead>{t('stations.sim.history.columns.from')}</TableHead>
                <TableHead>{t('stations.sim.history.columns.to')}</TableHead>
                <TableHead>{t('stations.sim.history.columns.reason')}</TableHead>
                <TableHead>{t('stations.sim.history.columns.source')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.map((row) => {
                const sourceKey = attachmentSourceKey(row.source);
                const reasonKey =
                  row.detachReason == null ? null : detachReasonKey(row.detachReason);
                const masked = maskIccid(row.iccid);
                return (
                  <TableRow key={row.id} data-testid={`station-sim-history-${String(row.id)}`}>
                    <TableCell className="whitespace-nowrap">
                      {canReadSims && row.simId != null ? (
                        <EntityLink to={`/sims/${row.simId}`} className="text-link hover:underline">
                          {masked}
                        </EntityLink>
                      ) : (
                        masked
                      )}
                      {!row.confirmed && (
                        <Badge variant="outline" className="ml-2">
                          {t('stations.sim.history.unconfirmed')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatDateTime(row.attachedAt, timezone)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {row.detachedAt == null ? (
                        <Badge variant="success">{t('sims.detail.attachments.open')}</Badge>
                      ) : (
                        formatDateTime(row.detachedAt, timezone)
                      )}
                    </TableCell>
                    <TableCell>
                      {row.detachReason == null
                        ? ''
                        : reasonKey != null
                          ? t(reasonKey)
                          : row.detachReason}
                    </TableCell>
                    <TableCell>{sourceKey != null ? t(sourceKey) : row.source}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </TabPanel>
  );
}
