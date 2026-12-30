// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate of one charger (GET /v1/stations/:id/certificate-install) and what its
// installation shows. The states and reasons are those of the run
// (packages/services/src/certificate-install-step.ts); nothing here decides one.

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { CHARGER_CERTIFICATES_KEY } from './authority';
import type { CertificateDevice } from './devices';

export type InstallState =
  | 'queued'
  | 'preparing'
  | 'requested'
  | 'signed'
  | 'installed'
  | 'switching'
  | 'returning'
  | 'not_back'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface InstallRunView {
  id: string;
  /** `server_root`: only while it runs; it brings a root, no certificate of the charger. */
  kind: 'install' | 'renewal' | 'server_root';
  state: InstallState;
  reason: string | null;
  detail: string | null;
  cancellable: boolean;
  awaySince: string | null;
  keepsProfile: boolean;
  keepsCertificate: boolean;
  startedBy: 'operator' | 'batch' | 'automatic' | 'setup_code';
  startedByName: string | null;
  authorityName: string | null;
  certificateValidTo: string | null;
  createdAt: string;
  stateSince: string;
  requestedAt: string | null;
  signedAt: string | null;
  installedAt: string | null;
  finishedAt: string | null;
}

export interface StationCertificate {
  device: CertificateDevice;
  securityProfile: number;
  ocppProtocol: 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';
  support: 'unknown' | 'supported' | 'not_supported';
  supportCheckedAt: string | null;
  problem: string | null;
  needsInterface: boolean;
  trustsServer: boolean;
  charging: boolean;
  activeCertificates: number;
  /** Its certificate of this CSMS has ended, and nobody allowed it yet. */
  canAllowExpired: boolean;
  expiredAllowedUntil: string | null;
  run: InstallRunView | null;
}

/**
 * The texts for this kind of station: `<key>_controller` where one speaks of the charger and the page
 * is of a Local Controller, else the text itself.
 */
export function useDeviceTexts(type: CertificateDevice['type']): TFunction {
  const { t } = useTranslation();
  return useMemo(() => {
    if (type !== 'controller') return t;
    const translate = t as (key: string, options: Record<string, unknown>) => string;
    return ((key: string, options?: Record<string, unknown>) =>
      translate(key, { ...options, context: 'controller' })) as unknown as TFunction;
  }, [t, type]);
}

export const stationCertificateKey = (stationId: string) =>
  [...CHARGER_CERTIFICATES_KEY, 'station', stationId] as const;
export const stationCertificateUrl = (stationId: string): string =>
  `/v1/stations/${stationId}/certificate-install`;

const FINAL: readonly InstallState[] = ['done', 'failed', 'cancelled'];
export const isOpen = (run: InstallRunView | null | undefined): run is InstallRunView =>
  run != null && !FINAL.includes(run.state);

/** A step takes some seconds; the event of a change can be lost. */
const RUNNING_REFRESH_MS = 5000;

export function useStationCertificate(stationId: string): UseQueryResult<StationCertificate> {
  const canRead = useHasPermission('certificates:read');
  return useQuery({
    queryKey: stationCertificateKey(stationId),
    queryFn: () => api.get<StationCertificate>(stationCertificateUrl(stationId)),
    enabled: canRead,
    refetchInterval: ({ state }) => (isOpen(state.data?.run) ? RUNNING_REFRESH_MS : false),
  });
}

export const INSTALL_STEPS = ['requested', 'signed', 'installed', 'back_online'] as const;
export type InstallStep = (typeof INSTALL_STEPS)[number];

export interface StepView {
  step: InstallStep;
  state: 'done' | 'current' | 'failed' | 'open';
  at: string | null;
}

/** The step an open run is at. */
const CURRENT: Partial<Record<InstallState, number>> = {
  queued: 0,
  preparing: 0,
  requested: 0,
  signed: 2,
  installed: 3,
  switching: 3,
  returning: 3,
  not_back: 3,
};

/** The four steps with their times: those behind the run are done, the next one goes on or failed. */
export function runSteps(run: InstallRunView): StepView[] {
  const times = [
    run.signedAt == null ? null : (run.requestedAt ?? run.signedAt),
    run.signedAt,
    run.installedAt,
    run.state === 'done' ? run.finishedAt : null,
  ];
  const behind = times.findIndex((at) => at == null);
  const at = run.state === 'done' ? INSTALL_STEPS.length : (CURRENT[run.state] ?? behind);
  return INSTALL_STEPS.map((step, i) => ({
    step,
    at: i < at ? (times[i] ?? null) : null,
    state: i < at ? 'done' : i > at ? 'open' : isOpen(run) ? 'current' : 'failed',
  }));
}

/** The text key of what an open run does or waits for now. */
export function currentText(run: InstallRunView): string {
  const key = 'chargerCertificates.run.now';
  if (run.state === 'not_back') return `${key}.not_back`;
  if (run.awaySince != null) return `${key}.away`;
  if (run.reason != null) return `${key}.${run.reason}`;
  if (run.kind === 'renewal' && ['installed', 'switching', 'returning'].includes(run.state)) {
    return `${key}.reconnecting`;
  }
  return `${key}.${run.state}`;
}
