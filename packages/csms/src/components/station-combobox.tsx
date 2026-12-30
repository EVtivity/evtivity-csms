// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox } from '@/components/entity-combobox';
import { StatusDot } from '@/components/ui/status-dot';
import { STATION_LOOKUP } from '@/components/picker-lookups';

interface Station {
  id: string;
  stationId: string;
  isOnline: boolean;
  siteName?: string | null;
  siteTimezone?: string | null;
}

export interface StationSelection {
  id: string;
  stationId: string;
  /** The time zone of its site; missing when the lookup does not return it. */
  siteTimezone?: string | null;
}

interface StationComboboxProps {
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  /** The input id, so a `Label htmlFor` names the field. */
  id?: string | undefined;
  /** Draws the field border in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  value: StationSelection | null;
  onSelect: (station: StationSelection | null) => void;
  siteId?: string | undefined;
  // Hide stations whose id is in this set. Used by the bulk reservation flow
  // to prevent the same station appearing in two slots.
  excludeIds?: ReadonlySet<string> | undefined;
}

/**
 * Search the stations by OCPP id and pick one, optionally within one site; over several sites
 * each choice names its site. A viewer
 * with `stations:search` but without `stations:read` searches the lookup (`STATION_LOOKUP`).
 */
export function StationCombobox({
  'aria-describedby': describedBy,
  id,
  invalid,
  value,
  onSelect,
  siteId,
  excludeIds,
}: StationComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<Station>
      aria-describedby={describedBy}
      id={id}
      invalid={invalid}
      value={value?.id ?? ''}
      valueLabel={value?.stationId ?? null}
      onChange={(_stationId, station) => {
        onSelect(
          station == null
            ? null
            : {
                id: station.id,
                stationId: station.stationId,
                siteTimezone: station.siteTimezone ?? null,
              },
        );
      }}
      placeholder={t('stations.searchPlaceholder')}
      excludeIds={excludeIds}
      queryKey="stations"
      source="/stations"
      lookup={STATION_LOOKUP}
      listPath="/v1/stations"
      listParams={siteId != null && siteId !== '' ? { siteId } : undefined}
      itemPath={(stationId) => `/v1/stations/${encodeURIComponent(stationId)}`}
      getLabel={(station) => station.stationId}
      renderItem={(station) => (
        <>
          <span className="font-medium">{station.stationId}</span>
          <StatusDot tone={station.isOnline ? 'success' : 'muted'} className="ml-2" />
          {(siteId == null || siteId === '') && station.siteName != null && (
            <span className="ml-2 text-xs text-muted-foreground">{station.siteName}</span>
          )}
        </>
      )}
    />
  );
}
