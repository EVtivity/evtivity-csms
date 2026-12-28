// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api';
import { OcppLogTable } from '@/components/OcppLogTable';
import type { OcppLogEntry } from '@/components/OcppLogTable';
import { useListPage } from '@/hooks/use-list-page';

interface OcppCommandsResponse {
  data: OcppLogEntry[];
  total: number;
}

export interface ReservationCommandsTabProps {
  reservationId: string;
  timezone: string;
}

export function ReservationCommandsTab({
  reservationId,
  timezone,
}: ReservationCommandsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['reservations', reservationId, 'commands', page, limit],
    queryFn: () =>
      api.get<OcppCommandsResponse>(
        `/v1/reservations/${reservationId}/commands?page=${String(page)}&limit=${String(limit)}`,
      ),
    enabled: reservationId !== '',
  });

  const entries = data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = pageCount(total);

  return (
    <OcppLogTable
      title={t('reservations.commands')}
      entries={entries}
      page={page}
      totalPages={totalPages}
      onPageChange={setPage}
      timezone={timezone}
      emptyMessage={t('reservations.noCommands')}
      isLoading={isLoading}
      isError={isError}
      onRetry={() => {
        void refetch();
      }}
      rowTestIdPrefix="reservation-command-row"
      showStationColumn
      showResponseTimeColumn
    />
  );
}
