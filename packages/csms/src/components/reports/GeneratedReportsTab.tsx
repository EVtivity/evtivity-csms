// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useMemo } from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { apiFileName, downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';
import { formatFileSize } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ListFilterBar } from '@/components/FilterBar';
import { reportStatusVariant } from '@/lib/status-variants';
import { LoadingLogo } from '@/components/loading-logo';
import { useReportTypes } from '@/hooks/use-report-types';
import { EmptyState, ErrorState, TableStateRow } from '@/components/ui/content-state';
import { useHasPermission } from '@/lib/auth';

/** The sort keys of `GET /v1/reports` (the API list sort definition in `lib/sorts/`). */
const REPORT_SORT_KEYS = [
  'name',
  'reportType',
  'format',
  'status',
  'fileSize',
  'createdAt',
] as const;

const REPORT_STATUSES = ['pending', 'generating', 'completed', 'failed'] as const;

interface Report {
  id: string;
  name: string;
  reportType: string;
  format: string;
  status: string;
  fileSize: number | null;
  createdAt: string;
  completedAt: string | null;
}

export function GeneratedReportsTab(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const canWriteReports = useHasPermission('reports:write');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const { all: reportTypes } = useReportTypes();

  const listSort = useListSort(REPORT_SORT_KEYS, {
    reportType: Object.fromEntries(
      reportTypes.map(({ type }) => [type, t(`reports.types.${type}`, type)]),
    ),
    status: Object.fromEntries(
      REPORT_STATUSES.map((status) => [status, t(`reports.statuses.${status}`, status)]),
    ),
  });
  const extraParams = useMemo(
    () => ({ ...(typeFilter ? { reportType: typeFilter } : {}), ...listSort.params }),
    [typeFilter, listSort.params],
  );

  const {
    data: reports,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
  } = usePaginatedQuery<Report>('reports', '/v1/reports', extraParams);

  const hasGenerating = reports?.some((r) => r.status === 'pending' || r.status === 'generating');

  useQuery({
    queryKey: ['reports-poll', page, typeFilter],
    queryFn: () => {
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      return null;
    },
    refetchInterval: hasGenerating ? 5000 : false,
    enabled: hasGenerating === true,
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: string) => api.delete(`/v1/reports/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      // A report delete is listed in the page's History (report_schedule audit).
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
    },
  });

  return (
    <Card>
      <CardContent className="pt-6 space-y-4">
        <div className="flex justify-end">
          <ListFilterBar
            layout="inline"
            filters={
              <Select
                aria-label={t('common.filterByReportType')}
                className="w-auto"
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">{t('common.all')}</option>
                {reportTypes.map(({ type }) => (
                  <option key={type} value={type}>
                    {t(`reports.types.${type}`, type)}
                  </option>
                ))}
              </Select>
            }
            activeCount={typeFilter ? 1 : 0}
          />
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="name" sort={listSort}>
                  {t('reports.name')}
                </SortableTableHead>
                <SortableTableHead sortKey="reportType" sort={listSort}>
                  {t('reports.reportType')}
                </SortableTableHead>
                <SortableTableHead sortKey="format" sort={listSort}>
                  {t('reports.format')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={listSort}>
                  {t('reports.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="fileSize" sort={listSort}>
                  {t('reports.size')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('reports.created')}
                </SortableTableHead>
                <TableHead>{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={7}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={7}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {reports?.map((report) => (
                <TableRow key={report.id}>
                  <TableCell className="font-medium">{report.name}</TableCell>
                  <TableCell>
                    {t(`reports.types.${report.reportType}`, report.reportType)}
                  </TableCell>
                  <TableCell className="uppercase">{report.format}</TableCell>
                  <TableCell>
                    <Badge variant={reportStatusVariant(report.status)}>
                      {t(`reports.statuses.${report.status}`, report.status)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {report.fileSize != null ? formatFileSize(report.fileSize) : '-'}
                  </TableCell>
                  <TableCell>{formatDateTime(report.createdAt, timezone)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
                      {report.status === 'completed' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            // A download is listed in the page's History.
                            downloadApiFile(`/v1/reports/${report.id}/download`, (headers) =>
                              apiFileName(headers, report.name),
                            )
                              .catch((err: unknown) => {
                                toast({ title: getErrorMessage(err, t), variant: 'destructive' });
                              })
                              .finally(() => {
                                void queryClient.invalidateQueries({
                                  queryKey: ['audit', 'report_schedule'],
                                });
                              });
                          }}
                        >
                          {t('reports.download')}
                        </Button>
                      )}
                      {canWriteReports && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setDeleteId(report.id);
                          }}
                        >
                          {t('reports.deleteReport')}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {reports?.length === 0 && (
                <TableStateRow colSpan={7}>
                  <EmptyState>{t('reports.noReports')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </div>

        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

        <ConfirmDialog
          open={deleteId != null}
          onOpenChange={(open) => {
            if (!open) setDeleteId(null);
          }}
          title={t('reports.deleteReport')}
          description={t('reports.confirmDeleteReport')}
          confirmLabel={t('common.delete')}
          confirmIcon={<Trash2 className="h-4 w-4" />}
          onConfirm={() => {
            if (deleteId != null) {
              deleteMutation.mutate(deleteId);
              setDeleteId(null);
            }
          }}
        />
      </CardContent>
    </Card>
  );
}
