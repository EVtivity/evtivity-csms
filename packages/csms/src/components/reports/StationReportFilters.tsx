// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { DriverCombobox } from '@/components/driver-combobox';
import {
  useCanPickDrivers,
  useCanPickSites,
  useCanPickStations,
} from '@/components/picker-lookups';
import { SiteCombobox } from '@/components/site-combobox';
import { StationIdCombobox } from '@/components/station-id-combobox';
import { FormField } from '@/components/ui/form-field';

export const STATION_FILTER_KEYS = ['siteId', 'stationId', 'driverId'] as const;

export type StationFilterValues = Partial<Record<(typeof STATION_FILTER_KEYS)[number], string>>;

/** The values that are set, of filter values or of a schedule's stored filters. */
export function readStationFilterValues(
  filters: Record<string, string> | StationFilterValues | null | undefined,
): StationFilterValues {
  const values: StationFilterValues = {};
  for (const key of STATION_FILTER_KEYS) {
    const value = filters?.[key];
    if (value != null && value !== '') values[key] = value;
  }
  return values;
}

/**
 * The site, station and driver pickers of a station report, for the Generate and Schedules
 * tabs: each shows only for a report type that takes it and a viewer who may search it.
 */
export function StationReportFilters({
  idPrefix,
  typeFilters,
  values,
  onChange,
}: {
  idPrefix: string;
  typeFilters: readonly string[];
  values: StationFilterValues;
  onChange: (values: StationFilterValues) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const site = useCanPickSites() && typeFilters.includes('siteId');
  const station = useCanPickStations() && typeFilters.includes('stationId');
  const driver = useCanPickDrivers() && typeFilters.includes('driverId');
  if (!site && !station && !driver) return null;
  const set = (change: StationFilterValues): void => {
    onChange(readStationFilterValues({ ...values, ...change }));
  };
  return (
    <div className="grid gap-4 sm:grid-cols-2 items-start">
      {site && (
        <FormField id={`${idPrefix}-site`} label={t('reports.site')}>
          <SiteCombobox
            id={`${idPrefix}-site`}
            value={values.siteId ?? ''}
            placeholder={t('common.all')}
            onChange={(siteId) => {
              set({ siteId, stationId: '' });
            }}
          />
        </FormField>
      )}
      {station && (
        <FormField id={`${idPrefix}-station`} label={t('reports.station')}>
          <StationIdCombobox
            id={`${idPrefix}-station`}
            value={values.stationId ?? ''}
            siteId={values.siteId}
            placeholder={t('common.all')}
            onChange={(stationId) => {
              set({ stationId });
            }}
          />
        </FormField>
      )}
      {driver && (
        <FormField id={`${idPrefix}-driver`} label={t('reports.driver')}>
          <DriverCombobox
            id={`${idPrefix}-driver`}
            value={values.driverId == null ? null : { id: values.driverId, name: '' }}
            placeholder={t('common.all')}
            onSelect={(picked) => {
              set({ driverId: picked?.id ?? '' });
            }}
          />
        </FormField>
      )}
    </div>
  );
}
