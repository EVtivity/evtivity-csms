// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { type CircuitStationStatus } from './CircuitStationTable';

/** A badge beside the name of the selected item. */
export type PaneBadge = {
  label: string;
  variant: 'success' | 'outline' | 'info' | 'warning';
  title?: string;
  testId: string;
};

/** The badges beside a station's name: online state, then what only this pane shows. */
export function stationBadges(t: TFunction, station: CircuitStationStatus): PaneBadge[] {
  const out: PaneBadge[] = [
    {
      label: station.isOnline ? t('status.online') : t('status.offline'),
      variant: station.isOnline ? 'success' : 'outline',
      testId: 'station-badge-online',
    },
  ];
  if (station.hasActiveSession) {
    out.push({
      label: t('loadManagement.activeSession'),
      variant: 'info',
      title: t('loadManagement.activeSessionHint'),
      testId: 'station-badge-session',
    });
  }
  if (station.limitReserved === true) {
    out.push({
      label: t('loadManagement.limitReserved'),
      variant: 'warning',
      title: t('loadManagement.limitReservedNote'),
      testId: 'station-badge-reserved',
    });
  }
  if (station.limitRefusalBackoff === true) {
    out.push({
      label: t('loadManagement.refusalBackoff'),
      variant: 'warning',
      title: t('loadManagement.refusalBackoffHint'),
      testId: 'station-badge-backoff',
    });
  }
  return out;
}
