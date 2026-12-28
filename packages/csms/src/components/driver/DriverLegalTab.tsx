// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type {
  LegalDocumentKey,
  LegalDocumentNames,
  LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { Badge } from '@/components/ui/badge';
import { ErrorState, EmptyState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { legalDocumentName } from '@/lib/legal-documents';
import { formatDateTime } from '@/lib/timezone';

type AcceptanceKind = 'accepted' | 'acknowledged';
type AcceptanceChannel = 'registration' | 'portal' | 'app';

export interface DriverLegalAcceptances {
  documents: {
    key: LegalDocumentKey;
    names: LegalDocumentNames;
    requirement: LegalRequirement;
    currentVersion: { id: string; number: number; publishedAt: string } | null;
    accepted: { versionNumber: number; kind: AcceptanceKind; acceptedAt: string } | null;
    owed: boolean;
  }[];
  history: {
    id: number;
    documentKey: LegalDocumentKey;
    documentNames: LegalDocumentNames;
    /** The document is archived: no longer shown or owed; the answer is kept. */
    documentArchived: boolean;
    versionId: string;
    versionNumber: number;
    kind: AcceptanceKind;
    channel: AcceptanceChannel;
    ipAddress: string | null;
    userAgent: string | null;
    acceptedAt: string;
  }[];
}

/**
 * The driver's Legal tab: each document's status (the version answered last,
 * when, and whether the current version is owed) and every answer the driver
 * gave, newest first. Needs legalDocuments:read, drivers:read and all-site access.
 */
export function DriverLegalTab({
  driverId,
  timezone,
}: {
  driverId: string;
  timezone: string;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['drivers', driverId, 'legal-acceptances'],
    queryFn: () => api.get<DriverLegalAcceptances>(`/v1/drivers/${driverId}/legal-acceptances`),
  });

  const retry = (): void => {
    void refetch();
  };

  return (
    <div className="space-y-6">
      <TabPanel title={t('drivers.legal.title')} body="flush">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('drivers.legal.document')}</TableHead>
                <TableHead>{t('drivers.legal.currentVersion')}</TableHead>
                <TableHead>{t('drivers.legal.lastAnswer')}</TableHead>
                <TableHead>{t('drivers.legal.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableStateRow colSpan={4}>
                  <LoadingState />
                </TableStateRow>
              ) : isError || data == null ? (
                <TableStateRow colSpan={4}>
                  <ErrorState onRetry={retry} />
                </TableStateRow>
              ) : (
                data.documents.map((doc) => (
                  <TableRow key={doc.key} data-testid={`driver-legal-${doc.key}`}>
                    <TableCell className="font-medium">
                      {legalDocumentName(doc.names, i18n.language, doc.key)}
                    </TableCell>
                    <TableCell>
                      {doc.currentVersion == null
                        ? t('drivers.legal.notPublished')
                        : t('legalDocuments.versions.versionNumber', {
                            number: doc.currentVersion.number,
                          })}
                    </TableCell>
                    <TableCell>
                      {doc.accepted == null
                        ? t('drivers.legal.never')
                        : t(`drivers.legal.answer.${doc.accepted.kind}`, {
                            number: doc.accepted.versionNumber,
                            time: formatDateTime(doc.accepted.acceptedAt, timezone),
                          })}
                    </TableCell>
                    <TableCell>
                      {doc.owed ? (
                        <Badge variant="warning">{t('drivers.legal.owed')}</Badge>
                      ) : doc.requirement === 'none' || doc.currentVersion == null ? (
                        <Badge variant="secondary">{t('drivers.legal.notRequired')}</Badge>
                      ) : (
                        <Badge variant="success">{t('drivers.legal.upToDate')}</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </TabPanel>

      <TabPanel title={t('drivers.legal.history')} body="flush">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('drivers.legal.time')}</TableHead>
                <TableHead>{t('drivers.legal.document')}</TableHead>
                <TableHead>{t('drivers.legal.version')}</TableHead>
                <TableHead>{t('drivers.legal.kind')}</TableHead>
                <TableHead>{t('drivers.legal.channel')}</TableHead>
                <TableHead>{t('drivers.legal.ipAddress')}</TableHead>
                <TableHead>{t('drivers.legal.userAgent')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableStateRow colSpan={7}>
                  <LoadingState />
                </TableStateRow>
              ) : isError || data == null ? (
                <TableStateRow colSpan={7}>
                  <ErrorState onRetry={retry} />
                </TableStateRow>
              ) : data.history.length === 0 ? (
                <TableStateRow colSpan={7}>
                  <EmptyState>{t('drivers.legal.noHistory')}</EmptyState>
                </TableStateRow>
              ) : (
                data.history.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>{formatDateTime(row.acceptedAt, timezone)}</TableCell>
                    <TableCell data-testid={`driver-legal-history-${String(row.id)}`}>
                      {legalDocumentName(row.documentNames, i18n.language, row.documentKey)}
                      {row.documentArchived && (
                        <>
                          {' '}
                          <Badge variant="secondary">{t('drivers.legal.archived')}</Badge>
                        </>
                      )}
                    </TableCell>
                    <TableCell>
                      {t('legalDocuments.versions.versionNumber', { number: row.versionNumber })}
                    </TableCell>
                    <TableCell>{t(`drivers.legal.kinds.${row.kind}`)}</TableCell>
                    <TableCell>{t(`drivers.legal.channels.${row.channel}`)}</TableCell>
                    <TableCell>{row.ipAddress ?? t('common.na')}</TableCell>
                    <TableCell className="max-w-xs truncate" title={row.userAgent ?? undefined}>
                      {row.userAgent ?? t('common.na')}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </TabPanel>
    </div>
  );
}
