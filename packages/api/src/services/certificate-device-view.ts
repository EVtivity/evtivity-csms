// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A charger or a Local Controller as the certificate pages show it.

import { z } from 'zod';
import { CERTIFICATE_HEALTH, RENEWAL_WINDOW_DAYS } from '@evtivity/lib/certificate-health';
import type { CertificateDevice } from '@evtivity/services/certificate-devices';

const DAY_MS = 24 * 60 * 60 * 1000;

const nextRenewal = z
  .object({
    kind: z
      .enum(['date', 'due', 'waiting', 'running', 'offline', 'controller', 'by_hand', 'none'])
      .describe(
        'date: starts by itself at `at`. due: should have started at `at`. waiting: opened, not started yet. running: goes on now. offline: waits for the charger, last seen `at`. controller: the Local Controller renews it. by_hand: a person has to. none: no certificate',
      ),
    at: z.string().nullable().describe('Timestamp (ISO 8601)'),
  })
  .loose();

export const certificateDeviceViewSchema = z
  .object({
    id: z.string().describe('Station ID (charger) or Local Controller ID'),
    name: z.string().describe('OCPP identity'),
    type: z.enum(['charger', 'controller']),
    model: z.string().nullable(),
    siteId: z.string().nullable(),
    siteName: z.string().nullable(),
    online: z.boolean(),
    status: z
      .enum(CERTIFICATE_HEALTH)
      .describe('expired, renewal_failed, expiring_soon, none (no certificate) or valid'),
    validTo: z.string().nullable().describe('End of its certificate (ISO 8601)'),
    renewedAt: z.string().nullable().describe('When its certificate was signed (ISO 8601)'),
    nextRenewal,
    installation: z
      .enum(['waiting', 'running', 'not_back'])
      .nullable()
      .describe(
        'waiting: it has not started, for its group of a batch or its connection. not_back: the station did not come back online after its restart',
      ),
    failedRenewals: z.number().int().describe('Renewals that failed since then'),
    notSupported: z
      .enum(['not_supported', 'no_credentials', 'behind_controller'])
      .nullable()
      .describe(
        'Why it cannot get a certificate: it has no certificate functions, signs in without a password (security profile 0), or is connected through a Local Controller',
      ),
    mayStillSwitchUntil: z
      .string()
      .nullable()
      .describe(
        'An installation did not work, but the charger may still switch to its new certificate by itself. It would be refused after this time (ISO 8601)',
      ),
  })
  .loose();
export type CertificateDeviceView = z.infer<typeof certificateDeviceViewSchema>;

const iso = (time: Date | string | null): string | null =>
  time == null ? null : new Date(time).toISOString();

function next(device: CertificateDevice): z.infer<typeof nextRenewal> {
  // The one it has for its chargers. The CSMS renews the one it signs in with like any other.
  if (device.renewal === 'controller') return { kind: 'controller', at: null };
  if (device.runState != null) {
    return { kind: device.runState === 'queued' ? 'waiting' : 'running', at: null };
  }
  if (device.renewal == null) return { kind: 'none', at: null };
  if (device.renewal === 'by_hand' || !device.renewAutomatically) {
    return { kind: 'by_hand', at: null };
  }
  const from =
    device.renewAfter != null
      ? new Date(device.renewAfter)
      : device.validTo != null
        ? new Date(new Date(device.validTo).getTime() - RENEWAL_WINDOW_DAYS.from * DAY_MS)
        : null;
  if (from == null || from > new Date()) return { kind: 'date', at: iso(from) };
  if (!device.online) return { kind: 'offline', at: iso(device.lastSeenAt) };
  return { kind: 'due', at: iso(from) };
}

function installationOf(runState: string | null): CertificateDeviceView['installation'] {
  if (runState == null) return null;
  if (runState === 'queued') return 'waiting';
  return runState === 'not_back' ? 'not_back' : 'running';
}

export function certificateDeviceView(device: CertificateDevice): CertificateDeviceView {
  return {
    id: device.id,
    name: device.name,
    type: device.type,
    model: device.model,
    siteId: device.siteId,
    siteName: device.siteName,
    online: device.online,
    status: device.health,
    validTo: iso(device.validTo),
    renewedAt: iso(device.renewedAt),
    nextRenewal: next(device),
    installation: installationOf(device.runState),
    failedRenewals: device.failedRenewals,
    notSupported: device.notSupported,
    mayStillSwitchUntil: device.mayStillSwitch ? iso(device.mayStillSwitchUntil) : null,
  };
}
