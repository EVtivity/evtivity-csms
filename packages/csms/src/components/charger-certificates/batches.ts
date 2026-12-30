// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Certificate batches (/v1/certificate-batches) and how their status and results look. Where a
// charger of a batch stands is the server's word (`result`); nothing here decides it.

import type { TFunction } from 'i18next';
import type { CertificateHealth } from '@evtivity/lib/certificate-health';
import type { BadgeProps } from '@/components/ui/badge';
import { useWriteAllowed } from '@/lib/write-access';
import { CHARGER_CERTIFICATES_KEY, commonNameOf } from './authority';

export type BatchKind = 'install' | 'renewal' | 'server_root';
export type BatchStatus = 'running' | 'paused' | 'stopped' | 'cancelled' | 'completed';

/** In the order an operator looks at them. */
export const BATCH_RESULTS = [
  'not_back',
  'failed',
  'installing',
  'waiting_for_car',
  'offline',
  'not_started',
  'done',
  'cancelled',
] as const;
export type BatchResult = (typeof BATCH_RESULTS)[number];

export interface CertificateBatch {
  id: string;
  kind: BatchKind;
  /** Subject of the root a batch `server_root` installs. */
  serverRootName: string | null;
  status: BatchStatus;
  pauseReason: 'operator' | 'group_failed' | null;
  scope: {
    type: 'stations' | 'filter';
    siteName: string | null;
    search: string | null;
    status: CertificateHealth | null;
    /** The filter names a site the user may not see. */
    siteHidden: boolean;
  };
  groupSize: number;
  currentGroup: number;
  groups: number;
  total: number;
  counts: Record<BatchResult, number>;
  /** Chargers that did not come back online and hold the batch back. */
  notBack: number;
  /** Of the total, at sites the user may not see: counted, never named. */
  hiddenChargers: number;
  stoppedBy: { id: string; name: string } | null;
  startedByName: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface BatchCharger {
  stationId: string;
  name: string;
  siteName: string | null;
  group: number;
  result: BatchResult;
  state: string;
  reason: string | null;
  detail: string | null;
  stateSince: string;
  awaySince: string | null;
  finishedAt: string | null;
}

/** Which chargers a new batch takes; without a condition all. */
export interface BatchTarget {
  stationIds?: string[];
  siteId?: string;
  search?: string;
  status?: string;
}

export interface BatchPreview {
  startable: number;
  charging: number;
  offline: number;
  supportUnknown: number;
  needsInterface: number;
  hasCertificate: number;
  noCertificate: number;
  hasRoot: number;
  running: number;
  refused: { reason: string; count: number }[];
}

export const BATCHES_KEY = [...CHARGER_CERTIFICATES_KEY, 'batches'] as const;
export const batchPath = (id: string): string => `/certificates/batches/${id}`;
export const NEW_BATCH_PATH = '/certificates/batches/new';

/** The event of a change reaches users of all sites only, and a step takes some seconds. */
export const BATCH_REFRESH_MS = 5000;

/** The permissions of an installation, for one charger or many. */
export const useCanChangeCertificates = (): boolean =>
  useWriteAllowed(['certificates:write', 'stations:write', 'settings.stationConfig:write']);

export const STATUS_BADGE: Record<BatchStatus, BadgeProps['variant']> = {
  running: 'info',
  paused: 'warning',
  stopped: 'destructive',
  cancelled: 'secondary',
  completed: 'success',
};

export const RESULT_BADGE: Record<BatchResult, BadgeProps['variant']> = {
  not_back: 'destructive',
  failed: 'destructive',
  installing: 'info',
  waiting_for_car: 'info',
  offline: 'outline',
  not_started: 'outline',
  done: 'success',
  cancelled: 'secondary',
};

/** Chargers whose installation has ended, whatever became of it. */
export const endedChargers = ({ counts }: Pick<CertificateBatch, 'counts'>): number =>
  counts.done + counts.failed + counts.cancelled;

/** What the batch does, with the name of the root it installs. */
export function kindText({ kind, serverRootName }: CertificateBatch, t: TFunction): string {
  const text = t(`chargerCertificates.batch.kind.${kind}`);
  return serverRootName == null ? text : `${text} (${commonNameOf(serverRootName)})`;
}

/** What was selected: the site, the filter in words, or a count. */
export function scopeText({ scope, total }: CertificateBatch, t: TFunction): string {
  if (scope.type === 'stations' || scope.siteHidden) {
    return t('chargerCertificates.batch.scope.selection', { count: total });
  }
  const parts = [
    scope.siteName,
    scope.status == null ? null : t(`chargerCertificates.health.${scope.status}`),
    scope.search == null || scope.search === ''
      ? null
      : t('chargerCertificates.batch.filterSearch', { text: scope.search }),
  ].filter((part) => part != null);
  return parts.length === 0 ? t('chargerCertificates.batch.scope.all') : parts.join(', ');
}
