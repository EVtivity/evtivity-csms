// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { parsePushReason, profileConflictReason } from '@evtivity/lib/push-reasons';

// Only the messages are read here, never the database.
vi.mock('@evtivity/database', () => ({
  db: {},
  chargingStations: {},
  stationConfigurations: {},
  circuits: {},
  panels: {},
  siteLoadManagement: {},
}));
vi.mock('drizzle-orm', () => ({ and: vi.fn(), eq: vi.fn(), inArray: vi.fn(), sql: vi.fn() }));

import * as ids from '../lib/charging-profile-id.js';
import { controllerZoneMessage } from '../lib/controller-zone-member.js';
import * as conflict from '../lib/load-management-profile-conflict.js';

// A push stores a code for the refusal of the load management rule and the page shows a sentence
// for it. Rows of earlier versions hold the English words: both go through the same table, so
// words that change here without the table fail.
const profile = { profileId: 7 } as Parameters<typeof ids.loadManagedMessage>[0];

describe('the reason of a refused charging profile', () => {
  it.each([
    ['controller_zone', controllerZoneMessage()],
    ['charging_plan', ids.plannedSessionMessage('T1')],
    ['charging_plan', ids.plannedConnectorMessage(1)],
    ['charging_plan', ids.plannedProfileIdMessage(7, 'T1')],
    ['charging_plan', ids.plannedClearMessage('T1')],
    ['load_managed_clear', ids.loadManagedClearMessage()],
    ['load_managed_clear', ids.unitBoxDefaultClearMessage()],
    ['load_managed_clear', ids.evseManagedClearMessage('T1')],
    ['load_managed_station_max', ids.loadManagedMessage(profile)],
    ['load_managed_station_max', ids.loadManagedMessage({ ...profile, profileId: null })],
    ['load_managed_tx_default', conflict.txDefaultLoadManagedMessage()],
    ['load_managed', conflict.txProfileLoadManagedMessage()],
    ['load_managed', ids.unitBoxDefaultMessage(1)],
    ['load_managed', ids.evseManagedSessionMessage('T1')],
    ['load_managed', ids.evseManagedConnectorMessage(1)],
    ['load_managed', ids.evseManagedProfileIdMessage(7, 'T1')],
  ])('is %s for "%s"', (reason, message) => {
    expect(profileConflictReason(message)).toBe(reason);
    expect(parsePushReason(message)).toBe(reason);
  });

  it.each([ids.reservedProfileIdMessage(7, 10), ids.limitCheckProfileIdMessage(7)])(
    'is profile_id_reserved for "%s"',
    (message) => {
      expect(parsePushReason(message)).toBe('profile_id_reserved');
    },
  );
});
