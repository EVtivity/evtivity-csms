// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox, type EntityComboboxProps } from '@/components/entity-combobox';
import { STATION_LOOKUP } from '@/components/picker-lookups';

export interface StationComboboxItem {
  id: string;
  stationId: string;
}

type StationIdComboboxProps = Omit<EntityComboboxProps<StationComboboxItem>, 'placeholder'> & {
  placeholder?: string | undefined;
  /** Limits the results to one site. */
  siteId?: string | undefined;
};

/**
 * Search the stations by station ID or model and pick one by its internal id
 * (filters and forms that hold only the id). Pass `siteId` to search one site. A
 * viewer with `stations:search` but without `stations:read` searches the lookup (`STATION_LOOKUP`).
 */
export function StationIdCombobox({
  placeholder,
  siteId,
  ...props
}: StationIdComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<StationComboboxItem>
      {...props}
      placeholder={placeholder ?? t('stations.searchPlaceholder')}
      queryKey="stations"
      source="/stations"
      lookup={STATION_LOOKUP}
      listPath="/v1/stations"
      listParams={siteId != null && siteId !== '' ? { siteId } : undefined}
      itemPath={(id) => `/v1/stations/${encodeURIComponent(id)}`}
      getLabel={(station) => station.stationId}
    />
  );
}
