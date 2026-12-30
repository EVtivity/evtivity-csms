// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { TabsContent } from '@/components/ui/tabs';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableHead,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { certificateSortTexts, certificateSourceText } from '@/lib/certificate-source';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { ListFilterBar } from '@/components/FilterBar';
import type { ColumnMeta } from '@/lib/column-visibility';
import { certificateStatusVariant, stationCertificateState } from '@/lib/status-variants';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';

/** The sort keys of `GET /v1/pnc/station-certificates` (the API list sort definition in `lib/sorts/`). */
const STATION_CERTIFICATE_SORT_KEYS = [
  'certificateType',
  'subject',
  'serialNumber',
  'validFrom',
  'validTo',
  'status',
  'source',
] as const;

export const STATION_CERTIFICATE_COLUMNS: ColumnMeta[] = [
  {
    key: 'station',
    label: 'pnc.station',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  { key: 'status', label: 'common.status', defaultVisible: true, defaultVisibleMobile: true },
  {
    key: 'certificateType',
    label: 'pnc.certificateType',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  { key: 'subject', label: 'pnc.subject', defaultVisible: true, defaultVisibleMobile: false },
  {
    key: 'serialNumber',
    label: 'pnc.serialNumber',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  { key: 'validFrom', label: 'pnc.validFrom', defaultVisible: false, defaultVisibleMobile: false },
  { key: 'validTo', label: 'pnc.validTo', defaultVisible: true, defaultVisibleMobile: false },
  { key: 'source', label: 'pnc.source', defaultVisible: false, defaultVisibleMobile: false },
];

interface StationCertificate {
  id: number;
  stationId: string;
  stationOcppId: string | null;
  confirmedAt: string | null;
  certificateType: string;
  serialNumber: string | null;
  issuer: string | null;
  subject: string | null;
  validFrom: string | null;
  validTo: string | null;
  status: string;
  /** Withdrawn because the station refused it, not by a person. */
  refusedByStation: boolean;
  revokedReason: string | null;
  source: string | null;
  createdAt: string;
}

/** Every state `stationCertificateState` gives. */
const STATION_CERTIFICATE_STATES = ['active', 'expired', 'revoked', 'refused', 'lost'];

function isExpiringSoon(validTo: string | null): boolean {
  if (validTo == null) return false;
  const diff = new Date(validTo).getTime() - Date.now();
  return diff > 0 && diff < 30 * 24 * 60 * 60 * 1000;
}

/** The state of a certificate: one the station refused or lost says so, never Revoked. */
function CertificateStatus({ cert }: { cert: StationCertificate }): React.JSX.Element {
  const { t } = useTranslation();
  const status = stationCertificateState(cert);
  return (
    <>
      <Badge variant={certificateStatusVariant(status)}>
        {t(`pnc.${status}` as 'pnc.active', { defaultValue: status })}
      </Badge>
      {cert.status === 'active' && cert.confirmedAt == null && (
        <p className="mt-1 text-xs text-muted-foreground">{t('pnc.waitingForAnswer')}</p>
      )}
    </>
  );
}

export function StationCertificatesTab(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();

  const [stationCertStatusFilter, setStationCertStatusFilter] = useState('');

  const { visibility, setVisibility } = useColumnVisibility(
    'station-certificates',
    STATION_CERTIFICATE_COLUMNS,
  );
  const stationCertSort = useListSort(
    STATION_CERTIFICATE_SORT_KEYS,
    certificateSortTexts(t, STATION_CERTIFICATE_STATES),
  );
  const stationCertParams = {
    ...(stationCertStatusFilter ? { status: stationCertStatusFilter } : {}),
    ...stationCertSort.params,
  };

  const {
    data: stationCerts,
    isLoading,
    isError,
    refetch,
    page: stationCertPage,
    totalPages: stationCertTotalPages,
    setPage: setStationCertPage,
  } = usePaginatedQuery<StationCertificate>(
    'pnc-station-certificates',
    '/v1/pnc/station-certificates',
    stationCertParams,
  );

  return (
    <TabsContent value="station">
      <Card>
        <CardHeader
          variant="actions"
          title={t('pnc.stationCertificates')}
          filterBar={
            <ListFilterBar
              layout="inline"
              filters={
                <Select
                  aria-label={t('common.filterByStatus')}
                  value={stationCertStatusFilter}
                  onChange={(e) => {
                    setStationCertStatusFilter(e.target.value);
                  }}
                  className="w-32"
                >
                  <option value="">{t('common.all')}</option>
                  <option value="active">{t('pnc.active')}</option>
                  <option value="expired">{t('pnc.expired')}</option>
                  <option value="revoked">{t('pnc.revoked')}</option>
                </Select>
              }
              activeCount={stationCertStatusFilter ? 1 : 0}
              columns={
                <ColumnVisibilityToggle
                  tableKey="station-certificates"
                  columns={STATION_CERTIFICATE_COLUMNS}
                  visibility={visibility}
                  onChange={setVisibility}
                />
              }
            />
          }
        />
        <CardContent>
          {isLoading ? (
            <LoadingState />
          ) : isError ? (
            <ErrorState onRetry={refetch} />
          ) : stationCerts == null || stationCerts.length === 0 ? (
            <EmptyState>{t('pnc.noStationCertificates')}</EmptyState>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('pnc.station')}</TableHead>
                    {visibility['status'] === true && (
                      <SortableTableHead sortKey="status" sort={stationCertSort}>
                        {t('common.status')}
                      </SortableTableHead>
                    )}
                    {visibility['certificateType'] === true && (
                      <SortableTableHead sortKey="certificateType" sort={stationCertSort}>
                        {t('pnc.certificateType')}
                      </SortableTableHead>
                    )}
                    {visibility['subject'] === true && (
                      <SortableTableHead sortKey="subject" sort={stationCertSort}>
                        {t('pnc.subject')}
                      </SortableTableHead>
                    )}
                    {visibility['serialNumber'] === true && (
                      <SortableTableHead sortKey="serialNumber" sort={stationCertSort}>
                        {t('pnc.serialNumber')}
                      </SortableTableHead>
                    )}
                    {visibility['validFrom'] === true && (
                      <SortableTableHead sortKey="validFrom" sort={stationCertSort}>
                        {t('pnc.validFrom')}
                      </SortableTableHead>
                    )}
                    {visibility['validTo'] === true && (
                      <SortableTableHead sortKey="validTo" sort={stationCertSort}>
                        {t('pnc.validTo')}
                      </SortableTableHead>
                    )}
                    {visibility['source'] === true && (
                      <SortableTableHead sortKey="source" sort={stationCertSort}>
                        {t('pnc.source')}
                      </SortableTableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stationCerts.map((cert) => (
                    <TableRow key={cert.id}>
                      <TableCell>
                        <EntityLink
                          to={`/stations/${cert.stationId}`}
                          className="text-link hover:underline"
                        >
                          {cert.stationOcppId ?? t('common.unnamedStation')}
                        </EntityLink>
                      </TableCell>
                      {visibility['status'] === true && (
                        <TableCell>
                          <CertificateStatus cert={cert} />
                        </TableCell>
                      )}
                      {visibility['certificateType'] === true && (
                        <TableCell>
                          {t(
                            `pnc.certificateTypes.${cert.certificateType}` as 'pnc.certificateTypes.V2GRootCertificate',
                            { defaultValue: cert.certificateType },
                          )}
                        </TableCell>
                      )}
                      {visibility['subject'] === true && (
                        <TableCell className="max-w-48 truncate" title={cert.subject ?? undefined}>
                          {cert.subject ?? '-'}
                        </TableCell>
                      )}
                      {visibility['serialNumber'] === true && (
                        <TableCell>{cert.serialNumber ?? '-'}</TableCell>
                      )}
                      {visibility['validFrom'] === true && (
                        <TableCell>
                          {cert.validFrom != null ? formatDateTime(cert.validFrom, timezone) : '-'}
                        </TableCell>
                      )}
                      {visibility['validTo'] === true && (
                        <TableCell>
                          {cert.validTo != null ? formatDateTime(cert.validTo, timezone) : '-'}
                          {isExpiringSoon(cert.validTo) && (
                            <Badge variant="secondary" className="ml-1">
                              {t('pnc.expiring')}
                            </Badge>
                          )}
                        </TableCell>
                      )}
                      {visibility['source'] === true && (
                        <TableCell>{certificateSourceText(t, cert.source)}</TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Pagination
                page={stationCertPage}
                totalPages={stationCertTotalPages}
                onPageChange={setStationCertPage}
              />
            </>
          )}
        </CardContent>
      </Card>
    </TabsContent>
  );
}
