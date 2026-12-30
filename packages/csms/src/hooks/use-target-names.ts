// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TargetFilterOptions } from '@/components/TargetFilterFields';
import { api } from '@/lib/api';

interface TargetNames {
  siteName: (id: string) => string;
  vendorName: (id: string) => string;
  stationName: (id: string) => string;
}

/**
 * The names of a saved target filter. The list of stations is limited, so the request names the
 * saved one. A record that is gone reads "Deleted", never its ID.
 */
export function useTargetNames(
  endpoint: string,
  queryKeyPrefix: readonly unknown[],
  stationId: string | null | undefined,
): TargetNames {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: [...queryKeyPrefix, 'names', stationId ?? ''],
    queryFn: () =>
      api.get<TargetFilterOptions>(
        stationId == null
          ? endpoint
          : `${endpoint}?${new URLSearchParams({ stationId }).toString()}`,
      ),
  });
  const shown = (name: string | undefined): string =>
    data == null ? '-' : (name ?? t('common.deletedRecord'));
  return {
    siteName: (id) => shown(data?.sites.find((s) => s.id === id)?.name),
    vendorName: (id) => shown(data?.vendors.find((v) => v.id === id)?.name),
    stationName: (id) => shown(data?.stations.find((s) => s.id === id)?.stationId),
  };
}
