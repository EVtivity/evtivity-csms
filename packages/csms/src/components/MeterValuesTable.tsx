// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ListFilterBar } from '@/components/FilterBar';
import { formatNumberUpTo } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

export interface MeterValueItem {
  id: number;
  timestamp: string;
  measurand: string | null;
  value: string;
  unit: string | null;
  phase: string | null;
  location: string | null;
  context: string | null;
}

export const COMMON_MEASURANDS = [
  'Energy.Active.Import.Register',
  'Energy.Active.Export.Register',
  'Power.Active.Import',
  'Power.Active.Export',
  'Current.Import',
  'Current.Export',
  'Voltage',
  'SoC',
  'Temperature',
  'Frequency',
  'Power.Offered',
];

interface MeterValuesTableProps {
  /** Query key prefix, such as ['sessions', id, 'meter-values']: live events invalidate it. */
  queryKey: string | readonly unknown[];
  url: string;
  description: string;
}

export function MeterValuesTable({
  queryKey,
  url,
  description,
}: MeterValuesTableProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();

  const [measurandFilter, setMeasurandFilter] = useState('');
  const extraParams = useMemo(
    () => (measurandFilter !== '' ? { measurand: measurandFilter } : undefined),
    [measurandFilter],
  );
  const {
    data: meterData,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
  } = usePaginatedQuery<MeterValueItem>(queryKey, url, extraParams);

  return (
    <TabPanel
      title={t('sessions.meterValuesTab')}
      description={description}
      isLoading={isLoading}
      isError={isError}
      onRetry={() => {
        refetch();
      }}
      isEmpty={meterData == null || meterData.length === 0}
      emptyMessage={t('sessions.noMeterValues')}
      filterBar={
        <ListFilterBar
          layout="inline"
          filters={
            <Select
              aria-label={t('common.filterByMeasurand')}
              value={measurandFilter}
              onChange={(e) => {
                setMeasurandFilter(e.target.value);
                setPage(1);
              }}
              className="w-64"
            >
              <option value="">{t('sessions.meterValueFilterMeasurand')}</option>
              {COMMON_MEASURANDS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          }
          activeCount={measurandFilter ? 1 : 0}
        />
      }
    >
      <div className="space-y-4">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sessions.meterValueTimestamp')}</TableHead>
                <TableHead>{t('sessions.meterValueMeasurand')}</TableHead>
                <TableHead className="text-right">{t('sessions.meterValueValue')}</TableHead>
                <TableHead>{t('sessions.meterValueUnit')}</TableHead>
                <TableHead>{t('sessions.meterValuePhase')}</TableHead>
                <TableHead>{t('sessions.meterValueContext')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(meterData ?? []).map((mv) => (
                <TableRow key={mv.id}>
                  <TableCell>{formatDateTime(mv.timestamp, timezone)}</TableCell>
                  <TableCell>{mv.measurand ?? '-'}</TableCell>
                  <TableCell className="text-right">
                    {/* Some stations send binary fractions (16536.899999999998). */}
                    {Number.isFinite(Number(mv.value))
                      ? formatNumberUpTo(Number(mv.value), 3)
                      : mv.value}
                  </TableCell>
                  <TableCell>{mv.unit ?? '-'}</TableCell>
                  <TableCell>{mv.phase ?? '-'}</TableCell>
                  <TableCell>{mv.context ?? '-'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>
    </TabPanel>
  );
}
