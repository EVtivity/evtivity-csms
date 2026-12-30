// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The most authorities the CSMS trusts: a Local Controller refuses a longer list as a whole.

import type postgres from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_TRUSTED_AUTHORITIES } from '@evtivity/lib/charger-authority-limit';

vi.mock('@evtivity/database', () => ({ settingAuditLog: {}, writeAuditIn: vi.fn() }));

import { stopTrustingChargerAuthority, storeChargerAuthority } from '../charger-authority.js';
import type { NewAuthority } from '../charger-authority.js';
import {
  controllerTrustProblem,
  stationTrustLists,
  syncControllerTrust,
  trustListHash,
} from '../controller-trust.js';

interface Row {
  id: string;
  status: 'signing' | 'trusted' | 'removed';
  rsaOnly: boolean;
  ended: boolean;
}

let authorities: Row[];
let controller: { hash: string | null; refused: boolean };
let statements: string[];

/** Answers the statements of the services from `authorities` and one connected controller. */
function answer(text: string, values: unknown[]): unknown[] {
  if (text.includes('pg_advisory_xact_lock')) return [];
  if (text.includes('INSERT INTO charger_certificate_authorities')) {
    authorities.push({ id: String(values[0]), status: 'signing', rsaOnly: false, ended: false });
    return [];
  }
  if (text.includes('SELECT 1 FROM charger_certificate_authorities')) return [];
  if (text.includes("SET status = 'trusted'")) {
    const before = authorities.filter((a) => a.status === 'signing' && a.rsaOnly === values[0]);
    for (const row of before) row.status = 'trusted';
    return before;
  }
  if (text.includes("SET status = 'removed'")) {
    for (const row of authorities) if (row.id === values.at(-1)) row.status = 'removed';
    return [];
  }
  if (text.includes('SELECT certificate, chain, subject')) {
    return authorities
      .filter(({ status }) => status !== 'removed')
      .map(({ id, ended }) => ({ certificate: id, chain: null, subject: id, ended }));
  }
  if (text.includes('AS ended')) {
    return authorities.filter((a) => a.status === 'signing' && a.rsaOnly === values[0]);
  }
  if (text.includes('WITH accepted AS')) {
    return authorities.map((a) => ({ ...a, onlyWayIn: 0, mayStillSwitch: 0 }));
  }
  if (text.includes('SET station_trust_refused = false')) {
    controller.refused = false;
    return [];
  }
  if (text.includes('SET station_trust_hash')) {
    if (values[1] != null) controller.hash = values[1] as string;
    return [{ station_id: 'lc' }];
  }
  if (text.includes('SET station_trust_lease_until')) {
    return [{ id: 'lc', station_id: 'LC-1', lease: 'now' }];
  }
  if (text.includes('lc.station_trust_hash AS hash')) {
    return controller.refused ? [] : [{ id: 'lc', hash: controller.hash }];
  }
  if (text.includes('AS refused')) {
    // The condition of the statement: the first value says that there are too many.
    return values.includes(true) || controller.refused
      ? [{ refused: controller.refused, chargers: 2 }]
      : [];
  }
  return [];
}

const sql = Object.assign(
  (parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.join('?');
    statements.push(text);
    return Promise.resolve(answer(text, values));
  },
  { begin: (work: (tx: unknown) => unknown) => work(sql), unsafe: (text: string) => text },
) as unknown as postgres.Sql;

const trusted = (count: number, change: Partial<Row> = {}): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `old${String(i)}`,
    status: 'trusted',
    rsaOnly: false,
    ended: false,
    ...change,
  }));
const signing = (change: Partial<Row> = {}): Row => ({
  id: 'now',
  status: 'signing',
  rsaOnly: false,
  ended: false,
  ...change,
});
const NEXT: NewAuthority = {
  source: 'generated',
  organizationName: 'Example',
  certificate: 'pem',
  chain: null,
  privateKeyEnc: 'enc',
  rsaOnly: false,
  fingerprint: 'AA',
  subject: 'CN=Next',
  serialNumber: '1',
  validFrom: new Date(0),
  validTo: new Date(0),
};
const store = (change: Partial<NewAuthority> = {}) =>
  storeChargerAuthority(sql, { ...NEXT, ...change }, 'usr_1');
const send = vi.fn();
const sync = () => syncControllerTrust(sql, send, { warn: vi.fn() });
const signs = () => authorities.filter((a) => a.status === 'signing').map((a) => a.id);

beforeEach(() => {
  controller = { hash: null, refused: false };
  statements = [];
  send.mockReset().mockResolvedValue({ commandId: 'c', response: { status: 'Accepted' } });
});

describe('storing an authority', () => {
  it('takes the last place, then refuses the next one and leaves the one that signs', async () => {
    authorities = [...trusted(MAX_TRUSTED_AUTHORITIES - 2), signing()];
    expect(await store()).toMatchObject({ replaced: 'now' });
    const now = signs();
    expect(await store()).toBe('too_many');
    expect(await store({ rsaOnly: true })).toBe('too_many');
    expect(signs()).toEqual(now);
    expect(authorities).toHaveLength(MAX_TRUSTED_AUTHORITIES);
  });

  it('counts under the lock of the write', async () => {
    authorities = [signing()];
    await store();
    const at = (text: string) => statements.findIndex((s) => s.includes(text));
    expect(at('pg_advisory_xact_lock')).toBe(0);
    expect(at('SELECT certificate, chain, subject')).toBeGreaterThan(0);
    expect(at('SELECT certificate, chain, subject')).toBeLessThan(at('INSERT INTO'));
  });

  it('counts neither ended nor removed ones', async () => {
    authorities = [
      ...trusted(MAX_TRUSTED_AUTHORITIES, { ended: true }),
      ...trusted(MAX_TRUSTED_AUTHORITIES, { status: 'removed' }),
      signing(),
    ];
    expect(await store()).toMatchObject({ replaced: 'now' });
  });

  it('always replaces the one that signs once it has ended, but adds no RSA one then', async () => {
    authorities = [...trusted(MAX_TRUSTED_AUTHORITIES + 3), signing({ ended: true })];
    expect(await store({ rsaOnly: true })).toBe('too_many');
    expect(await store()).toMatchObject({ replaced: 'now' });
    // The new one is valid, so the next has to wait again.
    expect(await store()).toBe('too_many');
  });
});

describe('the list for the Local Controllers', () => {
  it('leaves out an ended authority, whose certificates a controller refuses anyway', async () => {
    authorities = [...trusted(1), signing(), ...trusted(1, { id: 'over', ended: true })];
    const list = (await stationTrustLists(sql, ['lc'])).get('lc');
    expect(list?.authorities).toEqual(['old0', 'now']);
  });

  it('is not sent while it is too long, and goes out by itself once it fits', async () => {
    authorities = [...trusted(MAX_TRUSTED_AUTHORITIES), signing()];
    controller.hash = 'before';
    expect(await sync()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(controller).toEqual({ hash: 'before', refused: false });

    authorities.shift();
    expect(await sync()).toBe(1);
    const list = (await stationTrustLists(sql, ['lc'])).get('lc');
    expect(controller.hash).toBe(list == null ? null : trustListHash(list));
  });

  it('goes to a controller that had refused a longer one, after a Stop Trusting', async () => {
    authorities = [...trusted(MAX_TRUSTED_AUTHORITIES), signing()];
    controller.refused = true;
    const seen = { onlyWayIn: 0, mayStillSwitch: 0 };
    expect(await stopTrustingChargerAuthority(sql, 'old0', seen, { actor: 'operator' })).toBe(
      'stopped',
    );
    expect(await sync()).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is named as the reason why chargers behind a controller may be out', async () => {
    authorities = [...trusted(MAX_TRUSTED_AUTHORITIES), signing()];
    controller.refused = true;
    expect(await controllerTrustProblem(sql, 'lc')).toEqual({ reason: 'too_many', chargers: 2 });
    authorities.shift();
    expect(await controllerTrustProblem(sql, 'lc')).toEqual({ reason: 'refused', chargers: 2 });
  });
});
