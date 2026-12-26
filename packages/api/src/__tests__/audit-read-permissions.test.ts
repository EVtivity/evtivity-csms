// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';

const held = vi.hoisted(() => ({ permissions: new Set<string>() }));
vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn(async (_r: unknown, p: string) => held.permissions.has(p)),
  requestReachesStationData: vi.fn(async () => true),
}));

import { AUDIT_TABLES } from '@evtivity/database';
import { AUDIT_READ_PERMISSION, hideSiteRowFields } from '../lib/audit-read-permissions.js';

/**
 * Audited types whose history needs only audit:read and the site scope: their
 * resource has no read permission of its own beyond what every audit reader
 * holds for the site (stations, sites) or the audit route limits them itself
 * (AI conversations to their owner).
 */
const AUDIT_READ_ONLY_TYPES = new Set([
  'site',
  'station',
  'station_image',
  'local_auth_list',
  'event_alert_rule',
  'ai_conversation',
]);

describe('audit read permissions (security review Z-L1 of beta.23, case 714)', () => {
  it('names a read permission for every audited type outside the audit-read-only list', () => {
    const missing = Object.keys(AUDIT_TABLES).filter(
      (type) =>
        !AUDIT_READ_ONLY_TYPES.has(type) &&
        AUDIT_READ_PERMISSION[type as keyof typeof AUDIT_READ_PERMISSION] == null,
    );
    expect(missing).toEqual([]);
  });

  it.each([
    ['session', 'sessions:read'],
    ['reservation', 'reservations:read'],
    ['tariff', 'pricing:read'],
    ['pricing_group', 'pricing:read'],
    ['pricing_assignment', 'pricing:read'],
    ['holiday', 'pricing:read'],
    ['support_case', 'support:read'],
    ['ocpi_partner', 'roaming:read'],
    ['certificate', 'certificates:read'],
    ['smart_charging_template', 'smartCharging:read'],
    ['config_template', 'settings.stationConfig:read'],
    ['firmware_campaign', 'settings.firmware:read'],
    ['maintenance_event', 'maintenance:read'],
    ['ai_insight', 'aiInsights:read'],
    ['ai_proposal', 'aiInsights:read'],
    ['notification_template', 'notifications:read'],
    ['station_message_template', 'settings.integrations:read'],
    ['sim', 'sims:read'],
  ] as const)('%s rows need %s', (type, permission) => {
    expect(AUDIT_READ_PERMISSION[type]).toBe(permission);
  });
});

describe('site rows of the site simulation (Z-I2 of beta.23)', () => {
  const rows = [
    {
      entityType: 'site',
      before: null,
      after: { cars: 2, driverId: 'drv_1', status: 'running' },
    },
    { entityType: 'driver', before: null, after: { driverId: 'drv_1' } },
  ];
  const request = {} as FastifyRequest;

  it('leaves the driver id out of site rows without drivers:read', async () => {
    held.permissions = new Set();
    const out = await hideSiteRowFields(request, rows);
    expect(out[0]?.after).toEqual({ cars: 2, status: 'running' });
    expect(out[1]?.after).toEqual({ driverId: 'drv_1' });
  });

  it('keeps it with drivers:read', async () => {
    held.permissions = new Set(['drivers:read']);
    const out = await hideSiteRowFields(request, rows);
    expect(out[0]?.after).toEqual({ cars: 2, driverId: 'drv_1', status: 'running' });
  });

  it('leaves the electricity cost totals out without payments:read', async () => {
    const costs = [
      {
        entityType: 'site',
        before: { electricityCostCents: 7 },
        after: { electricityCostCents: 9 },
      },
    ];
    held.permissions = new Set(['drivers:read']);
    expect(await hideSiteRowFields(request, costs)).toEqual([
      { entityType: 'site', before: {}, after: {} },
    ]);
    held.permissions = new Set(['payments:read']);
    expect(await hideSiteRowFields(request, costs)).toEqual(costs);
  });
});
