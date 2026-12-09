// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { OcppProtocol } from '@evtivity/lib/ocpp-version';
import type { SimulatorDeviceProfileId } from '@evtivity/lib/simulator-device-profiles';

/**
 * How one named charger model behaves where it departs from the OCPP
 * specification. A profile holds only observed behavior, each with its source;
 * every unset field follows the specification of the station's OCPP version.
 */
export interface DeviceProfile {
  id: SimulatorDeviceProfileId;
  label: string;
  ocppProtocols: readonly OcppProtocol[];
  /** Where each observed behavior comes from. */
  sources: readonly string[];
  /** BootNotification values; not read yet, since no profile has observed ones. */
  identity?: { vendor?: string; model?: string; firmwareVersion?: string };
  hardware?: {
    /** EVSEs 2n-1 and 2n (for evsesPerBox 2) form box n and share currentA per phase. */
    box?: { evsesPerBox: number; currentA: number };
  };
  connection?: {
    /**
     * After a connection loss without a power loss, the device sends
     * BootNotification on reconnect and keeps its running transactions (the
     * specification resumes without one).
     */
    bootNotificationOnReconnect?: boolean;
  };
  configuration?: {
    /** Configuration keys the device does not know (left out of GetConfiguration). */
    hiddenKeys?: readonly string[];
  };
  messages?: {
    /** GetCompositeSchedule for connector 0 answers Rejected. */
    compositeRejectsConnectorZero?: boolean;
    /**
     * GetCompositeSchedule of a connector answers its charging profile limit now in
     * the requested unit, -1 while no profile limits it.
     */
    compositeReportsLimitNow?: boolean;
  };
  smartCharging?: {
    /** SetChargingProfile purposes the device answers Rejected. */
    rejectsPurposes?: readonly string[];
    /** The highest TxDefaultProfile stack level the device accepts. */
    maxTxDefaultStackLevel?: number;
    /** TxDefaultProfile kinds (chargingProfileKind) the device answers Rejected. */
    rejectsTxDefaultKinds?: readonly string[];
  };
}

export const DEVICE_PROFILES: Readonly<Record<SimulatorDeviceProfileId, DeviceProfile>> = {
  abl_em4: {
    id: 'abl_em4',
    label: 'ABL eM4 master and extenders',
    ocppProtocols: ['ocpp1.6'],
    sources: [
      'GitHub discussion 64, tester report 2026-11-26: ChargePointMaxProfile rejected, TxDefaultProfile at stack level 0 accepted, no smart charging configuration keys, GetCompositeSchedule per connector in A and W (-1 before any profile) and rejected for connector 0',
      'GitHub discussion 64, tester reply 2026-11-26T16:59:09Z (discussioncomment-19928076): TxDefaultProfile at stack level 0 Relative works, at stack level 0 Absolute answered Rejected, at stack level 1 (Relative and Absolute) not working, its answer not stated',
      'GitHub discussion 59: boxes of 2 connectors behind 3 x 32 A fuses',
      'GitHub issue 76, reporter comment 2026-12-08: after a CSMS restart (no power loss) the master reconnected with a BootNotification (ABL, model 100000002, firmware 2.5, OCPP 1.6), EVSEs 1, 6 and 11 reported Charging and their sessions continued',
      'Untested on the device, left at the specification: ChangeConfiguration of the hidden keys, TxProfile, the answer to TxDefaultProfile at stack level 1 (kept Rejected), W unit on TxDefaultProfile',
    ],
    hardware: { box: { evsesPerBox: 2, currentA: 32 } },
    connection: { bootNotificationOnReconnect: true },
    configuration: {
      hiddenKeys: [
        'SupportedFeatureProfiles',
        'ChargingScheduleAllowedChargingRateUnit',
        'ChargeProfileMaxStackLevel',
        'ChargingScheduleMaxPeriods',
        'MaxChargingProfilesInstalled',
      ],
    },
    messages: { compositeRejectsConnectorZero: true, compositeReportsLimitNow: true },
    smartCharging: {
      rejectsPurposes: ['ChargePointMaxProfile'],
      maxTxDefaultStackLevel: 0,
      rejectsTxDefaultKinds: ['Absolute'],
    },
  },
};

/** The device profile a station runs, or null for a station that follows the specification. */
export function resolveDeviceProfile(
  id: string | null | undefined,
  protocol: OcppProtocol,
): { profile: DeviceProfile | null; problem: 'unknown' | 'protocol' | null } {
  if (id == null) return { profile: null, problem: null };
  const profile = (DEVICE_PROFILES as Readonly<Record<string, DeviceProfile>>)[id];
  if (profile == null) return { profile: null, problem: 'unknown' };
  if (!profile.ocppProtocols.includes(protocol)) return { profile: null, problem: 'protocol' };
  return { profile, problem: null };
}

/** The box an EVSE belongs to (1-based), from its OCPP EVSE number. */
export function boxOf(evseId: number, evsesPerBox: number): number {
  return Math.floor((evseId - 1) / Math.max(1, evsesPerBox)) + 1;
}
