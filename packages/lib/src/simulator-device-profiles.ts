// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Ids of the simulator device profiles: a simulator station with one answers like
// that charger model instead of the OCPP specification. The css_stations CHECK
// lists the same ids.
export const SIMULATOR_DEVICE_PROFILE_IDS = ['abl_em4'] as const;

export type SimulatorDeviceProfileId = (typeof SIMULATOR_DEVICE_PROFILE_IDS)[number];

export function isSimulatorDeviceProfileId(value: unknown): value is SimulatorDeviceProfileId {
  return (
    typeof value === 'string' && (SIMULATOR_DEVICE_PROFILE_IDS as readonly string[]).includes(value)
  );
}
