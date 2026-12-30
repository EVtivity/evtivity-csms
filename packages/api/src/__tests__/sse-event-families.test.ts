// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every event family published on csms_events (directly, through notifyChange
// or through announceCsmsEvent) has a read permission or is listed as open on purpose. The operator
// SSE stream refuses an event of a family in neither list, so a new family
// fails here until it is mapped.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  OPEN_EVENT_FAMILIES,
  eventReadPermissions,
  isEventPermitted,
  mappedEventFamilies,
} from '../routes/events.js';

const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '__tests__', '__integration__', 'generated']);
const PATTERNS = [
  /(?:eventType|type)\s*:\s*['`]([a-z][A-Za-z]*)\.[A-Za-z]/g,
  /notifyChange\(\s*['`]([a-z][A-Za-z]*)\.[A-Za-z]/g,
];

/** The event families named in the source files that publish SSE events. */
function publishedFamilies(): Map<string, string> {
  const families = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!path.endsWith('.ts') || path.endsWith('.test.ts')) continue;
      const source = readFileSync(path, 'utf8');
      if (
        !source.includes("'csms_events'") &&
        !source.includes('notifyChange(') &&
        !source.includes('announceCsmsEvent(')
      ) {
        continue;
      }
      for (const pattern of PATTERNS) {
        for (const match of source.matchAll(pattern)) {
          const family = match[1] as string;
          if (!families.has(family)) families.set(family, path.slice(PACKAGES.length));
        }
      }
    }
  };
  for (const pkg of readdirSync(PACKAGES)) {
    const src = join(PACKAGES, pkg, 'src');
    try {
      if (statSync(src).isDirectory()) walk(src);
    } catch {
      // fail-open: a package without a src folder publishes nothing
    }
  }
  return families;
}

describe('SSE event families', () => {
  it('maps every published family to a read permission or lists it as open', () => {
    const known = new Set([...mappedEventFamilies(), ...OPEN_EVENT_FAMILIES]);
    const families = publishedFamilies();
    expect(families.size).toBeGreaterThan(10);
    const missing = [...families].filter(([family]) => !known.has(family));
    expect(missing).toEqual([]);
  });

  it('sends depot plan events with loadManagement:read and departure events with fleets:read', () => {
    expect(eventReadPermissions('fleetCharging.updated')).toEqual(['loadManagement:read']);
    expect(eventReadPermissions('departure.changed')).toEqual(['fleets:read']);
    expect(isEventPermitted(['loadManagement:read'], { eventType: 'fleetCharging.updated' })).toBe(
      true,
    );
    expect(isEventPermitted(['fleets:write'], { eventType: 'departure.changed' })).toBe(true);
    expect(isEventPermitted(['fleets:read'], { eventType: 'fleetCharging.updated' })).toBe(false);
    expect(isEventPermitted(['loadManagement:read'], { eventType: 'departure.changed' })).toBe(
      false,
    );
  });

  it('refuses an event of an unknown family and delivers an open one', () => {
    expect(eventReadPermissions('futureFamily.changed')).toBe(false);
    expect(isEventPermitted(['stations:read'], { eventType: 'futureFamily.changed' })).toBe(false);
    expect(isEventPermitted([], { eventType: 'payment.settled' })).toBe(true);
    expect(isEventPermitted(['stations:read'], { eventType: 'station.status' })).toBe(true);
    expect(isEventPermitted([], { eventType: 'station.status' })).toBe(false);
    // A station security event notice needs securityEvents:read, not stations:read.
    expect(isEventPermitted(['stations:read'], { eventType: 'station.securityEvent' })).toBe(false);
    expect(isEventPermitted(['securityEvents:read'], { eventType: 'station.securityEvent' })).toBe(
      true,
    );
  });

  it('needs every permission of a family: terminal payments need paymentTerminals:read and payments:read', () => {
    const event = { eventType: 'paymentTerminal.transactionChanged', terminalId: 'pt_1' };
    expect(eventReadPermissions(event.eventType)).toEqual([
      'paymentTerminals:read',
      'payments:read',
    ]);
    expect(isEventPermitted(['paymentTerminals:read'], event)).toBe(false);
    expect(isEventPermitted(['payments:read'], event)).toBe(false);
    expect(isEventPermitted(['paymentTerminals:read', 'payments:read'], event)).toBe(true);
  });

  it.each([
    ['audit.changed', 'audit:read', ['logs:read', 'invoices:read', 'stations:read']],
    ['notification.logged', 'notifications:read', ['logs:read', 'audit:read']],
    ['ledger.changed', 'payments:read', ['invoices:read', 'paymentTerminals:read']],
    ['invoice.changed', 'invoices:read', ['payments:read', 'fleets:read']],
    ['access.log', 'logs:read', ['audit:read', 'notifications:read']],
    ['roaming.syncLog', 'roaming:read', ['stations:read']],
    ['station.firmware', 'stations:read', ['settings.firmware:read']],
    ['station.webPayments', 'stations:read', ['sites:read', 'payments:read']],
    ['paymentTerminal.changed', 'paymentTerminals:read', ['payments:read', 'stations:read']],
  ])('%s reaches %s holders only', (eventType, permission, others) => {
    expect(isEventPermitted([permission], { eventType })).toBe(true);
    expect(isEventPermitted(others, { eventType })).toBe(false);
  });

  it('reads the permission maps only through eventReadPermissions (state model guard)', () => {
    const source = readFileSync(new URL('../routes/events.ts', import.meta.url), 'utf8');
    const start = source.indexOf('export function eventReadPermissions(');
    const end = source.indexOf('\n}\n', start);
    expect(start).toBeGreaterThan(0);
    for (const read of [
      'EVENT_FAMILY_PERMISSION[',
      'EVENT_TYPE_PERMISSION[',
      'OPEN_EVENT_FAMILIES.has(',
    ]) {
      const at = [...source.matchAll(new RegExp(read.replace(/[[(.]/g, '\\$&'), 'g'))].map(
        (m) => m.index,
      );
      expect(at.length).toBe(1);
      expect(at[0]).toBeGreaterThan(start);
      expect(at[0]).toBeLessThan(end);
    }
  });
});
