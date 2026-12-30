// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The chargers and Local Controllers of GET /v1/certificates/devices, and how their status looks.

import type { TFunction } from 'i18next';
import type { CertificateHealth } from '@evtivity/lib/certificate-health';
import type { BadgeProps } from '@/components/ui/badge';
import type { StatTileTone } from '@/components/ui/stat-tile';
import type { ColumnMeta } from '@/lib/column-visibility';
import { formatDate } from '@/lib/timezone';

export interface CertificateDevice {
  id: string;
  name: string;
  type: 'charger' | 'controller';
  model: string | null;
  siteId: string | null;
  siteName: string | null;
  online: boolean;
  status: CertificateHealth;
  validTo: string | null;
  renewedAt: string | null;
  nextRenewal: {
    kind: 'date' | 'due' | 'waiting' | 'running' | 'offline' | 'controller' | 'by_hand' | 'none';
    at: string | null;
  };
  installation: 'waiting' | 'running' | 'not_back' | null;
  failedRenewals: number;
  notSupported: 'not_supported' | 'no_credentials' | 'behind_controller' | null;
  mayStillSwitchUntil: string | null;
}

/** The tiles, in the order of the page. */
export const HEALTH_TILES: readonly CertificateHealth[] = [
  'valid',
  'expiring_soon',
  'renewal_failed',
  'expired',
  'none',
];

export const HEALTH_TONE: Record<CertificateHealth, StatTileTone> = {
  valid: 'success',
  expiring_soon: 'warning',
  renewal_failed: 'destructive',
  expired: 'destructive',
  none: 'default',
};

export const HEALTH_BADGE: Record<CertificateHealth, BadgeProps['variant']> = {
  valid: 'success',
  expiring_soon: 'warning',
  renewal_failed: 'destructive',
  expired: 'destructive',
  none: 'secondary',
};

export const DEVICE_COLUMNS: ColumnMeta[] = [
  {
    key: 'name',
    label: 'chargerCertificates.columns.name',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  {
    key: 'type',
    label: 'chargerCertificates.columns.type',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  {
    key: 'site',
    label: 'chargerCertificates.columns.site',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  { key: 'status', label: 'common.status', defaultVisible: true, defaultVisibleMobile: true },
  {
    key: 'expires',
    label: 'chargerCertificates.columns.expires',
    defaultVisible: true,
    defaultVisibleMobile: true,
  },
  {
    key: 'lastRenewal',
    label: 'chargerCertificates.columns.lastRenewal',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  {
    key: 'nextRenewal',
    label: 'chargerCertificates.columns.nextRenewal',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
];

/** The sort keys of the route (`certificateDeviceListSort` in the API). */
export const DEVICE_SORT_KEYS = [
  'name',
  'type',
  'site',
  'status',
  'expires',
  'lastRenewal',
] as const;
export type DeviceSortKey = (typeof DEVICE_SORT_KEYS)[number];

/** The page of a device: the certificates of a charger, the page of a controller. */
export function devicePath(device: Pick<CertificateDevice, 'id' | 'type'>): string {
  return device.type === 'controller'
    ? `/local-controllers/${device.id}`
    : `/stations/${device.id}?tab=certificates`;
}

/** What happens next with its certificate, in one line. */
export function nextRenewalText(
  { nextRenewal: { kind, at } }: CertificateDevice,
  t: TFunction,
  timezone: string,
): string {
  switch (kind) {
    case 'date':
      return at == null ? t('chargerCertificates.next.none') : formatDate(at, timezone);
    case 'due':
      return t('chargerCertificates.next.due', {
        date: at == null ? '' : formatDate(at, timezone),
      });
    case 'offline':
      return at == null
        ? t('chargerCertificates.next.neverOnline')
        : t('chargerCertificates.next.offline', { date: formatDate(at, timezone) });
    default:
      return t(`chargerCertificates.next.${kind}`);
  }
}
