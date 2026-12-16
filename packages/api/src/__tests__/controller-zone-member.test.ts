// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ member: false, conflictQueries: 0 }));

vi.mock('../lib/controller-zone-member.js', () => ({
  isControllerZoneMemberIdentity: vi.fn(() => Promise.resolve(state.member)),
  controllerZoneMessage: () => 'controller zone',
}));

// Every other rule answers "no conflict": only the zone member rule decides here.
vi.mock('../lib/charging-profile-id.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const none = vi.fn(() => {
    state.conflictQueries++;
    return Promise.resolve(null);
  });
  const no = vi.fn(() => {
    state.conflictQueries++;
    return Promise.resolve(false);
  });
  return {
    ...actual,
    isLoadManagedStationIdentity: no,
    loadManagedClearConflict: no,
    plannedClearConflict: none,
    evseManagedClearConflict: none,
    unitBoxDefaultClearConflict: no,
    maxExternalConstraintsIdByIdentity: none,
    plannedProfileIdConflict: none,
    evseManagedProfileIdConflict: none,
    unitBoxDefaultConflict: none,
    isPlannedTransaction: no,
    isEvseManagedTransaction: no,
    isPlannedConnectorSession: no,
    isEvseManagedConnectorSession: no,
  };
});

const { loadManagementProfileConflict } =
  await import('../lib/load-management-profile-conflict.js');

const profile = {
  evseId: 0,
  chargingProfile: { id: 7, stackLevel: 0, chargingProfilePurpose: 'TxDefaultProfile' },
};

describe('controller zone members (plan I4, Task 5.5)', () => {
  beforeEach(() => {
    state.member = false;
  });

  it('refuses every limit-setting message to a zone member', async () => {
    state.member = true;
    for (const [action, payload] of [
      ['SetChargingProfile', profile],
      ['ClearChargingProfile', { chargingProfileId: 7 }],
      ['UsePriorityCharging', { transactionId: 't', activate: true }],
      ['RequestStartTransaction', { evseId: 1, chargingProfile: profile.chargingProfile }],
      ['RemoteStartTransaction', { connectorId: 1, chargingProfile: profile.chargingProfile }],
    ] as const) {
      expect(await loadManagementProfileConflict('CS1', action, payload), action).toBe(
        'controller zone',
      );
    }
  });

  it('leaves a start without a profile and every message to other stations to the other rules', async () => {
    state.member = true;
    expect(
      await loadManagementProfileConflict('CS1', 'RequestStartTransaction', { evseId: 1 }),
    ).toBeNull();
    state.member = false;
    expect(await loadManagementProfileConflict('CS1', 'SetChargingProfile', profile)).toBeNull();
    expect(
      await loadManagementProfileConflict('CS1', 'ClearChargingProfile', { chargingProfileId: 7 }),
    ).toBeNull();
  });
});
