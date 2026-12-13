// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useClientPage } from '@/hooks/use-client-page';
import { formatCents, formatEnergy } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';

/** The fields of an invoice line the card reads. */
export interface BilledSessionLine {
  sessionId: string | null;
  sessionStationOcppId?: string | null;
  sessionStartedAt?: string | null;
  sessionEnergyWh?: number | null;
  /** Net amount of the line (tax excluded). */
  totalCents: number;
}

export interface BilledSession {
  sessionId: string;
  stationOcppId: string | null;
  startedAt: string | null;
  energyWh: number | null;
  netCents: number;
}

/** One row per billed session, in the order of its first line, with the net of all its lines. */
export function billedSessions(lines: readonly BilledSessionLine[]): BilledSession[] {
  const bySession = new Map<string, BilledSession>();
  for (const line of lines) {
    if (line.sessionId == null) continue;
    const known = bySession.get(line.sessionId);
    if (known != null) {
      known.netCents += line.totalCents;
      continue;
    }
    bySession.set(line.sessionId, {
      sessionId: line.sessionId,
      stationOcppId: line.sessionStationOcppId ?? null,
      startedAt: line.sessionStartedAt ?? null,
      energyWh: line.sessionEnergyWh ?? null,
      netCents: line.totalCents,
    });
  }
  return [...bySession.values()];
}

interface BilledSessionsCardProps {
  invoiceId: string;
  lines: readonly BilledSessionLine[];
  currency: string;
  timezone: string;
}

/** The charging sessions an invoice bills, each opening its session page. */
export function BilledSessionsCard({
  invoiceId,
  lines,
  currency,
  timezone,
}: BilledSessionsCardProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const sessions = useMemo(() => billedSessions(lines), [lines]);
  const { pageItems, page, totalPages, setPage } = useClientPage(sessions, invoiceId);
  if (sessions.length === 0) return null;

  return (
    <Card data-testid="billed-sessions-card">
      <CardHeader>
        <CardTitle>{t('invoices.billedSessions')}</CardTitle>
        <CardDescription>{t('invoices.billedSessionsDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('invoices.columns.station')}</TableHead>
                <TableHead>{t('invoices.columns.started')}</TableHead>
                <TableHead className="text-right">{t('invoices.columns.energy')}</TableHead>
                <TableHead className="text-right">{t('invoices.netAmount')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageItems.map((session) => (
                <TableRow
                  key={session.sessionId}
                  className={
                    canOpen(`/sessions/${encodeURIComponent(session.sessionId)}`)
                      ? 'cursor-pointer'
                      : undefined
                  }
                  data-testid={`billed-session-row-${session.sessionId}`}
                  onClick={
                    canOpen(`/sessions/${encodeURIComponent(session.sessionId)}`)
                      ? () => {
                          void navigate(`/sessions/${encodeURIComponent(session.sessionId)}`);
                        }
                      : undefined
                  }
                >
                  <TableCell className="font-medium text-link" data-testid="row-click-target">
                    {session.stationOcppId ?? t('common.unnamedStation')}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {session.startedAt != null
                      ? formatDateTime(session.startedAt, timezone)
                      : t('common.na')}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {session.energyWh != null ? formatEnergy(session.energyWh) : t('common.na')}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {formatCents(session.netCents, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {totalPages > 1 && (
          <div className="mt-4">
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
