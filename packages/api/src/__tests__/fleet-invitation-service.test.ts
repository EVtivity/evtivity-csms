// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';

const DEFAULT_LIMITS = {
  FLEET_INVITATION_ADDRESS_DAILY_LIMIT: 5,
  FLEET_INVITATION_USER_HOURLY_LIMIT: 20,
  FLEET_INVITATION_FLEET_DAILY_LIMIT: 100,
};
const mocks = vi.hoisted(() => ({
  config: {},
  isFleetEnabled: vi.fn(),
  writeAudit: vi.fn(),
  getCompanyName: vi.fn(),
  getDriverDefaults: vi.fn(),
  loadBillingMemberships: vi.fn(),
  dispatchDriverNotification: vi.fn(),
  dispatchSystemNotification: vi.fn(),
  notifyInviter: vi.fn(),
  notifyMemberJoined: vi.fn(),
  endDriverSessions: vi.fn(),
  argonHash: vi.fn(),
}));

vi.mock('argon2', () => ({ default: { hash: mocks.argonHash } }));
vi.mock(
  '../services/driver-email.service.js',
  async () => (await import('./helpers/driver-email-mock.js')).driverEmailMock,
);
vi.mock('drizzle-orm', async () => (await import('./helpers/mini-drizzle.js')).drizzleOps);
vi.mock('../lib/config.js', () => ({ config: mocks.config }));
vi.mock('@evtivity/services/template-dirs', () => ({ ALL_TEMPLATES_DIRS: ['templates'] }));
vi.mock('@evtivity/services/fleet-invitation-notice', () => ({
  notifyFleetInvitationInviter: mocks.notifyInviter,
}));
vi.mock('../services/fleet.service.js', () => ({ notifyMemberJoined: mocks.notifyMemberJoined }));
vi.mock('../services/refresh-token.service.js', () => ({
  endDriverSessions: mocks.endDriverSessions,
}));
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchDriverNotification: mocks.dispatchDriverNotification,
  dispatchSystemNotification: mocks.dispatchSystemNotification,
}));

vi.mock('@evtivity/database', async () => {
  const mini = await import('./helpers/mini-drizzle.js');
  const invitations = await import('@evtivity/database/src/lib/fleet-invitations.js');
  const billing = await import('@evtivity/database/src/lib/fleet-billing.js');
  const pgErrors = await import('@evtivity/database/src/lib/pg-errors.js');
  const priced = new Set<string>();
  const store = mini.createMiniDb({
    defaults: {
      fleet_invitations: (now) => ({
        status: 'pending',
        createdAt: now,
        respondedAt: null,
        driverId: null,
        revokedByUserId: null,
      }),
      drivers: () => ({ isActive: true, erasedAt: null, emailVerified: false, passwordHash: null }),
      fleet_drivers: (now) => ({ createdAt: now }),
    },
    unique: {
      fleet_drivers: [['fleetId', 'driverId']],
      fleet_invitations: [['tokenHash']],
      drivers: [['email']],
    },
    sqlValue: (text, ctx) => {
      // Replaced by a newer invitation: integration 195.
      if (text.includes('newer.created_at')) return false;
      if (text.includes('pricing_group_fleets')) return priced.has(String(ctx['fleets']?.['id']));
      throw new Error(`unknown sql ${text}`);
    },
  });
  return {
    __store: store,
    __priced: priced,
    db: store.db,
    client: {},
    drivers: mini.makeTable('drivers'),
    fleets: mini.makeTable('fleets'),
    fleetDrivers: mini.makeTable('fleet_drivers'),
    fleetInvitations: mini.makeTable('fleet_invitations'),
    users: mini.makeTable('users'),
    userFleetAssignments: mini.makeTable('user_fleet_assignments'),
    userPermissions: mini.makeTable('user_permissions'),
    userTokens: mini.makeTable('user_tokens'),
    fleetAuditLog: { name: 'fleet_audit_log' },
    driverAuditLog: { name: 'driver_audit_log' },
    writeAudit: mocks.writeAudit,
    isFleetEnabled: mocks.isFleetEnabled,
    getCompanyName: mocks.getCompanyName,
    getDriverDefaults: mocks.getDriverDefaults,
    loadBillingMemberships: mocks.loadBillingMemberships,
    pickAccountBilling: billing.pickAccountBilling,
    pgErrorCode: pgErrors.pgErrorCode,
    PG_UNIQUE_VIOLATION: pgErrors.PG_UNIQUE_VIOLATION,
    fleetInvitationExpiry: invitations.fleetInvitationExpiry,
    invitationIsOpen: invitations.invitationIsOpen,
    effectiveInvitationStatus: invitations.effectiveInvitationStatus,
    FLEET_INVITATION_TTL_DAYS: invitations.FLEET_INVITATION_TTL_DAYS,
    getPasswordPolicy: vi.fn(() =>
      Promise.resolve({
        minLength: 12,
        requireUppercase: true,
        requireLowercase: true,
        requireNumber: true,
        requireSymbol: false,
      }),
    ),
  };
});

import * as database from '@evtivity/database';
import type { MiniDb } from './helpers/mini-drizzle.js';
import { driverEmailMock } from './helpers/driver-email-mock.js';
import {
  createFleetInvitation,
  revokeFleetInvitation,
  listFleetInvitations,
  listDriverInvitations,
  getInvitationByToken,
  acceptFleetInvitation,
  declineFleetInvitation,
  registerWithFleetInvitation,
  normalizeInvitationEmail,
  invitationEmailName,
  INVITATION_EMAIL_NAME_MAX,
  fleetInvitationLimits,
} from '../services/fleet-invitation.service.js';

const INVITES_PER_ADDRESS_PER_DAY = DEFAULT_LIMITS.FLEET_INVITATION_ADDRESS_DAILY_LIMIT;
const INVITES_PER_USER_PER_HOUR = DEFAULT_LIMITS.FLEET_INVITATION_USER_HOURLY_LIMIT;
const INVITES_PER_FLEET_PER_DAY = DEFAULT_LIMITS.FLEET_INVITATION_FLEET_DAILY_LIMIT;

const store = (database as unknown as { __store: MiniDb }).__store;
const priced = (database as unknown as { __priced: Set<string> }).__priced;

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const FLEET = 'flt_000000000001';
const OTHER_FLEET = 'flt_000000000002';
const OPERATOR = 'usr_000000000001';
const FLEET_USER = 'usr_000000000002';
const DRIVER = 'drv_000000000001';
const PASSWORD = 'Correct-Horse-9-Battery';

const log = {
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as FastifyBaseLogger;
const actor = {
  actor: 'operator' as const,
  actorUserId: OPERATOR,
  actorDriverId: null,
  actorApiKeyId: null,
  actorLabel: null,
};

type Row = Record<string, unknown>;
const rows = (t: string): Row[] => (store.tables[t] ??= []);
const sha256 = (raw: string): string => crypto.createHash('sha256').update(raw).digest('hex');

function addFleet(id: string, over: Row = {}): void {
  rows('fleets').push({
    id,
    name: id === FLEET ? 'Northwind Vans' : 'Other Fleet',
    accountBillingEnabled: false,
    accountInvoiceRecipient: 'fleet',
    billingLegalName: null,
    ...over,
  });
}

function addUser(id: string, over: Row = {}, permissions: string[] = []): void {
  rows('users').push({
    id,
    isActive: true,
    accessScope: 'sites',
    hasAllSiteAccess: true,
    firstName: 'Olga',
    lastName: 'Operator',
    email: `${id}@example.com`,
    language: 'en',
    ...over,
  });
  for (const permission of permissions) rows('user_permissions').push({ userId: id, permission });
}

function addFleetUser(id: string, fleetId: string | null, permissions: string[]): void {
  addUser(id, { accessScope: 'fleets', hasAllSiteAccess: false, firstName: 'Finn' }, permissions);
  if (fleetId != null) {
    rows('user_fleet_assignments').push({ id: `ufa_${id}`, userId: id, fleetId });
  }
}

function addDriver(over: Row = {}): void {
  rows('drivers').push({
    id: DRIVER,
    email: 'ana@example.com',
    emailVerified: true,
    isActive: true,
    erasedAt: null,
    passwordHash: 'argon2:existing',
    firstName: 'Ana',
    lastName: 'Lee',
    language: 'de',
    ...over,
  });
}

let invSeq = 0;
/** Seeds an invitation and returns its raw token. */
function addInvitation(over: Row = {}): { id: string; raw: string } {
  invSeq += 1;
  const raw = crypto.randomBytes(32).toString('hex');
  const id = `fiv_seed${String(invSeq).padStart(8, '0')}`;
  rows('fleet_invitations').push({
    id,
    fleetId: FLEET,
    email: 'ana@example.com',
    tokenHash: sha256(raw),
    status: 'pending',
    invitedByUserId: OPERATOR,
    inviterScope: 'sites',
    inviterName: 'Olga Operator',
    driverId: null,
    expiresAt: new Date(NOW.getTime() + 3 * DAY),
    respondedAt: null,
    revokedByUserId: null,
    createdAt: new Date(NOW.getTime() - DAY),
    ...over,
  });
  return { id, raw };
}

const invitation = (id: string): Row | undefined =>
  rows('fleet_invitations').find((r) => r['id'] === id);
const members = (): Row[] => rows('fleet_drivers');
const auditActions = (): unknown[] =>
  mocks.writeAudit.mock.calls.map((c) => (c[1] as { action: string }).action);

async function codeOf(p: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
  try {
    await p;
  } catch (err) {
    return err as { statusCode: number; code: string };
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  Object.assign(mocks.config, { PORTAL_URL: 'https://portal.test', ...DEFAULT_LIMITS });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  store.reset();
  priced.clear();
  invSeq = 0;
  mocks.isFleetEnabled.mockResolvedValue(true);
  mocks.writeAudit.mockResolvedValue(undefined);
  mocks.getCompanyName.mockResolvedValue('Charge Co');
  mocks.getDriverDefaults.mockResolvedValue({
    language: 'es',
    timezone: 'Europe/Madrid',
    distanceUnit: 'km',
  });
  // A fresh array per call, as the database read returns.
  mocks.loadBillingMemberships.mockImplementation(() => Promise.resolve([]));
  mocks.dispatchDriverNotification.mockResolvedValue(undefined);
  mocks.dispatchSystemNotification.mockResolvedValue(undefined);
  mocks.notifyInviter.mockResolvedValue(undefined);
  mocks.notifyMemberJoined.mockResolvedValue(undefined);
  mocks.endDriverSessions.mockResolvedValue(undefined);
  mocks.argonHash.mockImplementation((pw: string) => Promise.resolve(`argon2:${pw}`));
  addFleet(FLEET);
  addFleet(OTHER_FLEET);
  addUser(OPERATOR, {}, ['fleets:write']);
});

afterEach(() => {
  vi.useRealTimers();
});

const ctx = (userId = OPERATOR) => ({ userId, actor, log });

describe('createFleetInvitation', () => {
  it('stores the trimmed, lowercased email and only the SHA-256 of the token', async () => {
    const { invitation: created, deliver } = await createFleetInvitation(
      FLEET,
      '  Ana@Example.COM ',
      ctx(),
    );
    const row = invitation(created.id);
    expect(row).toMatchObject({
      fleetId: FLEET,
      email: 'ana@example.com',
      status: 'pending',
      invitedByUserId: OPERATOR,
      inviterScope: 'sites',
      inviterName: 'Olga Operator',
    });
    expect(created.expiresAt.getTime()).toBe(NOW.getTime() + 7 * DAY);
    expect(row?.['tokenHash']).toMatch(/^[0-9a-f]{64}$/);

    await deliver();
    const url = (mocks.dispatchSystemNotification.mock.calls[0]?.[3] as { registerUrl: string })
      .registerUrl;
    const raw = new URL(url).searchParams.get('invitation') ?? '';
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.['tokenHash']).toBe(sha256(raw));
    expect(JSON.stringify(store.tables)).not.toContain(raw);
  });

  it('locks the fleet and the inviting user for update, and audits invitation_sent', async () => {
    await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    expect(store.locks).toEqual(
      expect.arrayContaining([
        // FOR UPDATE: concurrent invites are counted one after the other.
        { table: 'fleets', mode: 'update', rows: 1 },
        { table: 'users', mode: 'update', rows: 1 },
      ]),
    );
    expect(auditActions()).toEqual(['invitation_sent']);
  });

  it('answers before any driver lookup and the same for a known and an unknown email', async () => {
    addDriver();
    const known = await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    const unknown = await createFleetInvitation(FLEET, 'nobody@example.com', ctx());
    expect(store.log).not.toContain('select:drivers');
    expect(Object.keys(known.invitation).sort()).toEqual(['expiresAt', 'id']);
    expect(Object.keys(unknown.invitation).sort()).toEqual(['expiresAt', 'id']);
    expect(known.invitation.expiresAt).toEqual(unknown.invitation.expiresAt);
    await known.deliver();
    expect(store.log).toContain('select:drivers');
  });

  it('answers 404 FLEET_NOT_FOUND for a missing fleet', async () => {
    const err = await codeOf(createFleetInvitation('flt_missing00000', 'a@example.com', ctx()));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_NOT_FOUND' });
  });

  it('lets a fleet user invite to its own fleet and locks its assignment', async () => {
    addFleetUser(FLEET_USER, FLEET, ['fleetMembers:write']);
    const { invitation: created } = await createFleetInvitation(
      FLEET,
      'a@example.com',
      ctx(FLEET_USER),
    );
    expect(invitation(created.id)?.['inviterScope']).toBe('fleets');
    expect(store.locks).toContainEqual({
      table: 'user_fleet_assignments',
      mode: 'share',
      rows: 1,
    });
  });

  it('answers 404 FLEET_NOT_FOUND when the fleet user assignment is gone', async () => {
    addFleetUser(FLEET_USER, OTHER_FLEET, ['fleetMembers:write']);
    const err = await codeOf(createFleetInvitation(FLEET, 'a@example.com', ctx(FLEET_USER)));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_NOT_FOUND' });
    expect(rows('fleet_invitations')).toHaveLength(0);
  });

  it('answers 404 FLEET_NOT_FOUND for an inactive inviting user', async () => {
    rows('users')[0]!['isActive'] = false;
    const err = await codeOf(createFleetInvitation(FLEET, 'a@example.com', ctx()));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_NOT_FOUND' });
  });

  it('lets a site-restricted operator invite only to an unpriced fleet without account billing', async () => {
    rows('users')[0]!['hasAllSiteAccess'] = false;
    await expect(createFleetInvitation(FLEET, 'a@example.com', ctx())).resolves.toBeDefined();

    rows('fleets')[0]!['accountBillingEnabled'] = true;
    expect(await codeOf(createFleetInvitation(FLEET, 'b@example.com', ctx()))).toMatchObject({
      statusCode: 404,
      code: 'FLEET_NOT_FOUND',
    });

    rows('fleets')[0]!['accountBillingEnabled'] = false;
    priced.add(FLEET);
    expect(await codeOf(createFleetInvitation(FLEET, 'c@example.com', ctx()))).toMatchObject({
      statusCode: 404,
      code: 'FLEET_NOT_FOUND',
    });
    expect(rows('fleet_invitations')).toHaveLength(1);
  });

  it('refuses the 21st invitation of a user within an hour with 429', async () => {
    for (let i = 0; i < INVITES_PER_USER_PER_HOUR - 1; i++) {
      addInvitation({
        fleetId: OTHER_FLEET,
        email: `u${String(i)}@example.com`,
        createdAt: new Date(NOW.getTime() - 30 * 60 * 1000),
      });
    }
    // An hour-old one no longer counts.
    addInvitation({ email: 'old@example.com', createdAt: new Date(NOW.getTime() - 61 * 60_000) });
    await createFleetInvitation(FLEET, 'twentieth@example.com', ctx());
    const pendingBefore = addInvitation({ email: 'keep@example.com', createdAt: new Date(0) });
    const err = await codeOf(createFleetInvitation(FLEET, 'keep@example.com', ctx()));
    // The oldest counted one was sent 30 minutes ago, so a slot frees in 30 minutes.
    expect(err).toMatchObject({
      statusCode: 429,
      code: 'FLEET_INVITATION_RATE_LIMITED',
      limit: 'user',
      max: INVITES_PER_USER_PER_HOUR,
      retryAfterSeconds: 30 * 60,
    });
    // The refused request replaced nothing.
    expect(invitation(pendingBefore.id)?.['status']).toBe('pending');
  });

  it('refuses the 101st invitation of a fleet within 24 hours with 429', async () => {
    for (let i = 0; i < INVITES_PER_FLEET_PER_DAY; i++) {
      addInvitation({
        email: `f${String(i)}@example.com`,
        invitedByUserId: `usr_other${String(i).padStart(7, '0')}`,
        createdAt: new Date(NOW.getTime() - 23 * 60 * 60 * 1000),
      });
    }
    const before = rows('fleet_invitations').length;
    const err = await codeOf(createFleetInvitation(FLEET, 'x@example.com', ctx()));
    expect(err).toMatchObject({
      statusCode: 429,
      code: 'FLEET_INVITATION_RATE_LIMITED',
      limit: 'fleet',
      max: INVITES_PER_FLEET_PER_DAY,
      retryAfterSeconds: 60 * 60,
    });
    expect(rows('fleet_invitations')).toHaveLength(before);
    // Another fleet is not limited by it.
    await expect(createFleetInvitation(OTHER_FLEET, 'x@example.com', ctx())).resolves.toBeDefined();
  });

  it('replaces the pending invitation to the same address sent a day or more ago', async () => {
    const first = { invitation: addInvitation() };
    const second = await createFleetInvitation(FLEET, ' ANA@example.com', ctx());
    expect(invitation(first.invitation.id)).toMatchObject({
      status: 'revoked',
      revokedByUserId: OPERATOR,
      respondedAt: NOW,
    });
    expect(invitation(second.invitation.id)?.['status']).toBe('pending');
    const pending = rows('fleet_invitations').filter((r) => r['status'] === 'pending');
    expect(pending).toHaveLength(1);
    const lastAudit = mocks.writeAudit.mock.calls.at(-1)?.[1] as { after: { replaced: string[] } };
    expect(lastAudit.after.replaced).toEqual([first.invitation.id]);
  });
});

describe('five invitations per fleet and address a day (L2)', () => {
  it('lets a re-invite replace the open one until the address got five in 24 hours', async () => {
    expect(fleetInvitationLimits()).toEqual({
      perAddressPerDay: 5,
      perUserPerHour: 20,
      perFleetPerDay: 100,
    });
    const sent: string[] = [];
    for (let i = 0; i < INVITES_PER_ADDRESS_PER_DAY; i++) {
      const email = i % 2 === 0 ? 'ana@example.com' : ' ANA@example.com';
      sent.push((await createFleetInvitation(FLEET, email, ctx())).invitation.id);
    }
    // Each one replaced the open one before it.
    expect(sent.slice(0, -1).map((id) => invitation(id)?.['status'])).toEqual(
      Array<string>(INVITES_PER_ADDRESS_PER_DAY - 1).fill('revoked'),
    );
    const err = await codeOf(createFleetInvitation(FLEET, 'ana@example.com', ctx()));
    // All five were sent now, so the first leaves the window in 24 hours.
    expect(err).toMatchObject({
      statusCode: 429,
      code: 'FLEET_INVITATION_RATE_LIMITED',
      limit: 'address',
      max: INVITES_PER_ADDRESS_PER_DAY,
      retryAfterSeconds: 24 * 60 * 60,
    });
    expect(invitation(sent.at(-1) ?? '')?.['status']).toBe('pending');
    expect(rows('fleet_invitations')).toHaveLength(INVITES_PER_ADDRESS_PER_DAY);
  });

  it('counts revoked and declined invitations of the last 24 hours too', async () => {
    for (let i = 0; i < INVITES_PER_ADDRESS_PER_DAY; i++) {
      addInvitation({
        status: i % 2 === 0 ? 'declined' : 'revoked',
        createdAt: new Date(NOW.getTime() - (10 - i) * 60_000),
      });
    }
    const err = await codeOf(createFleetInvitation(FLEET, 'ana@example.com', ctx()));
    // The oldest, 10 minutes old, frees its slot 24 hours after it was sent.
    expect(err).toMatchObject({
      statusCode: 429,
      limit: 'address',
      retryAfterSeconds: 24 * 60 * 60 - 10 * 60,
    });
  });

  it('no longer counts an invitation to the address sent more than 24 hours ago', async () => {
    for (let i = 0; i < INVITES_PER_ADDRESS_PER_DAY - 1; i++) {
      addInvitation({ status: 'declined', createdAt: new Date(NOW.getTime() - 60_000) });
    }
    addInvitation({ status: 'declined', createdAt: new Date(NOW.getTime() - DAY - 1000) });
    await expect(createFleetInvitation(FLEET, 'ana@example.com', ctx())).resolves.toBeDefined();
  });

  it('lets another fleet invite the same address', async () => {
    await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    await expect(
      createFleetInvitation(OTHER_FLEET, 'ana@example.com', ctx()),
    ).resolves.toBeDefined();
  });
});

describe('invitation limits from the deployment configuration', () => {
  it('applies a raised per address limit', async () => {
    Object.assign(mocks.config, { FLEET_INVITATION_ADDRESS_DAILY_LIMIT: 7 });
    for (let i = 0; i < 6; i++) {
      addInvitation({ status: 'declined', createdAt: new Date(NOW.getTime() - (10 - i) * 60_000) });
    }
    await expect(createFleetInvitation(FLEET, 'ana@example.com', ctx())).resolves.toBeDefined();
    const err = await codeOf(createFleetInvitation(FLEET, 'ana@example.com', ctx()));
    expect(err).toMatchObject({ statusCode: 429, limit: 'address', max: 7 });
  });

  it('frees a slot only once the count falls below a lowered limit', async () => {
    Object.assign(mocks.config, { FLEET_INVITATION_ADDRESS_DAILY_LIMIT: 2 });
    // Four counted rows, 40, 30, 20 and 10 minutes old: the count must fall to
    // 1 for the next invitation to fit, so three must leave the window and the
    // third oldest (20 minutes) decides.
    for (const minutes of [40, 30, 20, 10]) {
      addInvitation({ status: 'declined', createdAt: new Date(NOW.getTime() - minutes * 60_000) });
    }
    const err = await codeOf(createFleetInvitation(FLEET, 'ana@example.com', ctx()));
    expect(err).toMatchObject({
      statusCode: 429,
      limit: 'address',
      max: 2,
      retryAfterSeconds: 24 * 60 * 60 - 20 * 60,
    });
  });

  it('applies the configured per user and per fleet limits', async () => {
    Object.assign(mocks.config, { FLEET_INVITATION_USER_HOURLY_LIMIT: 1 });
    await createFleetInvitation(FLEET, 'first@example.com', ctx());
    expect(await codeOf(createFleetInvitation(FLEET, 'second@example.com', ctx()))).toMatchObject({
      limit: 'user',
      max: 1,
    });
    Object.assign(mocks.config, { FLEET_INVITATION_USER_HOURLY_LIMIT: 20 });
    Object.assign(mocks.config, { FLEET_INVITATION_FLEET_DAILY_LIMIT: 1 });
    expect(await codeOf(createFleetInvitation(FLEET, 'third@example.com', ctx()))).toMatchObject({
      limit: 'fleet',
      max: 1,
    });
  });
});

describe('Fleets off (I4, L-F3)', () => {
  it('creates no invitation while Fleets is off, failing closed', async () => {
    mocks.isFleetEnabled.mockResolvedValue(false);
    const err = await codeOf(createFleetInvitation(FLEET, 'ana@example.com', ctx()));
    expect(err).toMatchObject({ statusCode: 403, code: 'FLEET_DISABLED' });
    expect(mocks.isFleetEnabled).toHaveBeenCalledWith({ failClosed: true });
    expect(rows('fleet_invitations')).toHaveLength(0);
    expect(auditActions()).toEqual([]);
  });

  it('sends no email when Fleets was turned off after the invitation was created', async () => {
    const { deliver } = await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    mocks.isFleetEnabled.mockResolvedValue(false);
    await deliver();
    expect(mocks.dispatchSystemNotification).not.toHaveBeenCalled();
    expect(mocks.dispatchDriverNotification).not.toHaveBeenCalled();
  });
});

describe('invitation email names (L3, L-2)', () => {
  it('makes a name one line and cuts it to the maximum', () => {
    expect(invitationEmailName('  Acme\r\nBcc: x@evil.example\t Vans ')).toBe(
      'Acme Bcc: x@evil.example Vans',
    );
    const long = invitationEmailName('A'.repeat(200));
    expect(Array.from(long)).toHaveLength(INVITATION_EMAIL_NAME_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(invitationEmailName('Short name')).toBe('Short name');
  });

  it('sends the fleet, company and inviter names one line and capped', async () => {
    rows('fleets')[0] = {
      ...rows('fleets')[0],
      name: 'Fleet\nAccount suspended',
      billingLegalName: `Visit evil.example ${'x'.repeat(120)}`,
    };
    rows('users')[0] = { ...rows('users')[0], firstName: 'Olga\r\n', lastName: 'Admin' };
    const { deliver } = await createFleetInvitation(FLEET, 'new@example.com', ctx());
    await deliver();
    const vars = mocks.dispatchSystemNotification.mock.calls[0]?.[3] as Record<string, string>;
    expect(vars['fleetName']).toBe('Fleet Account suspended');
    expect(Array.from(vars['fleetCompanyName'] ?? '').length).toBeLessThanOrEqual(
      INVITATION_EMAIL_NAME_MAX,
    );
    expect(vars['inviterName']).toBe('Olga Admin');
  });
});

describe('lock order (L-F2): fleet, then user, then invitation', () => {
  const order = (): string[] => store.locks.map((l) => `${l.table}:${l.mode}`);

  it('accept locks the fleet before the invitation', async () => {
    addDriver();
    const { id } = addInvitation();
    await acceptFleetInvitation(id, DRIVER, log);
    const locks = order();
    expect(locks.indexOf('fleets:share')).toBeGreaterThanOrEqual(0);
    expect(locks.indexOf('fleets:share')).toBeLessThan(locks.indexOf('fleet_invitations:update'));
  });

  it('registration locks the fleet before the invitation', async () => {
    const { raw } = addInvitation({ email: 'new@example.com' });
    await registerWithFleetInvitation(
      { token: raw, firstName: 'Nia', lastName: 'New', password: PASSWORD },
      log,
    );
    const locks = order();
    expect(locks.indexOf('fleets:share')).toBeGreaterThanOrEqual(0);
    expect(locks.indexOf('fleets:share')).toBeLessThan(locks.indexOf('fleet_invitations:update'));
  });

  it('create locks the fleet, then the user, before it replaces an invitation', async () => {
    await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    expect(order().slice(0, 2)).toEqual(['fleets:update', 'users:update']);
  });
});

describe('invitation email routing', () => {
  it('sends a driver with portal access the portal invitation without the token', async () => {
    addDriver();
    const { deliver } = await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    await deliver();
    expect(mocks.dispatchSystemNotification).not.toHaveBeenCalled();
    expect(mocks.dispatchDriverNotification).toHaveBeenCalledWith(
      {},
      'fleet.InvitationExistingDriver',
      DRIVER,
      expect.objectContaining({
        fleetName: 'Northwind Vans',
        invitationsUrl: 'https://portal.test/fleet-invitations',
        expiresInDays: 7,
      }),
      ['templates'],
    );
    expect(JSON.stringify(mocks.dispatchDriverNotification.mock.calls)).not.toContain(
      'invitation=',
    );
  });

  it('sends a new address the registration link in the default driver language', async () => {
    const { deliver } = await createFleetInvitation(FLEET, 'new@example.com', ctx());
    await deliver();
    expect(mocks.dispatchDriverNotification).not.toHaveBeenCalled();
    expect(mocks.dispatchSystemNotification).toHaveBeenCalledWith(
      {},
      'fleet.InvitationNewDriver',
      expect.objectContaining({ email: 'new@example.com', language: 'es' }),
      expect.objectContaining({
        registerUrl: expect.stringMatching(
          /^https:\/\/portal\.test\/join-fleet\?invitation=[0-9a-f]{64}$/,
        ),
      }),
      ['templates'],
    );
  });

  it('sends a driver without portal access the registration link in its language', async () => {
    addDriver({ passwordHash: null });
    const { deliver } = await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    await deliver();
    expect(mocks.dispatchSystemNotification).toHaveBeenCalledWith(
      {},
      'fleet.InvitationNewDriver',
      expect.objectContaining({ firstName: 'Ana', language: 'de' }),
      expect.anything(),
      ['templates'],
    );
  });

  it.each([
    ['inactive', { isActive: false }],
    ['erased', { erasedAt: new Date('2026-01-01T00:00:00Z') }],
  ])('sends an %s driver nothing', async (_label, over) => {
    addDriver(over);
    const { deliver } = await createFleetInvitation(FLEET, 'ana@example.com', ctx());
    await deliver();
    expect(mocks.dispatchDriverNotification).not.toHaveBeenCalled();
    expect(mocks.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('logs and swallows a send failure', async () => {
    mocks.dispatchSystemNotification.mockRejectedValueOnce(new Error('smtp down'));
    const { invitation: created, deliver } = await createFleetInvitation(
      FLEET,
      'new@example.com',
      ctx(),
    );
    await expect(deliver()).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ invitationId: created.id }),
      'Fleet invitation email not sent',
    );
  });
});

describe('revokeFleetInvitation', () => {
  it('revokes a pending invitation and audits it', async () => {
    const { id } = addInvitation();
    await expect(revokeFleetInvitation(FLEET, id, ctx())).resolves.toEqual({
      id,
      status: 'revoked',
    });
    expect(invitation(id)).toMatchObject({ status: 'revoked', revokedByUserId: OPERATOR });
    expect(auditActions()).toEqual(['invitation_revoked']);
  });

  it("answers 404 for another fleet's invitation and leaves it open", async () => {
    const { id } = addInvitation({ fleetId: OTHER_FLEET });
    const err = await codeOf(revokeFleetInvitation(FLEET, id, ctx()));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_INVITATION_NOT_FOUND' });
    expect(invitation(id)?.['status']).toBe('pending');
  });

  it.each(['accepted', 'declined', 'revoked', 'expired'])(
    'answers 409 for a %s invitation',
    async (status) => {
      const { id } = addInvitation({ status });
      const err = await codeOf(revokeFleetInvitation(FLEET, id, ctx()));
      expect(err).toMatchObject({ statusCode: 409, code: 'FLEET_INVITATION_NOT_PENDING' });
      expect(invitation(id)?.['status']).toBe(status);
    },
  );

  it('reads the fleet user assignment again under the fleet lock (L-F5, I6)', async () => {
    addFleetUser(FLEET_USER, FLEET, ['fleetMembers:write']);
    const { id } = addInvitation();
    await revokeFleetInvitation(FLEET, id, ctx(FLEET_USER));
    const locks = store.locks.map((l) => `${l.table}:${l.mode}`);
    expect(locks.slice(0, 3)).toEqual([
      'fleets:share',
      'users:share',
      'user_fleet_assignments:share',
    ]);
  });

  it('answers 404 FLEET_NOT_FOUND to a fleet user unassigned since, and revokes nothing', async () => {
    addFleetUser(FLEET_USER, null, ['fleetMembers:write']);
    const { id } = addInvitation();
    const err = await codeOf(revokeFleetInvitation(FLEET, id, ctx(FLEET_USER)));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_NOT_FOUND' });
    expect(invitation(id)?.['status']).toBe('pending');
    expect(auditActions()).toEqual([]);
  });

  it('answers 409 for a pending invitation past its expiry', async () => {
    const { id } = addInvitation({ expiresAt: new Date(NOW.getTime() - 1000) });
    const err = await codeOf(revokeFleetInvitation(FLEET, id, ctx()));
    expect(err).toMatchObject({ statusCode: 409, code: 'FLEET_INVITATION_NOT_PENDING' });
    expect(invitation(id)?.['status']).toBe('pending');
  });
});

describe('listFleetInvitations', () => {
  it('shows a pending invitation past its expiry as expired, newest first', async () => {
    const old = addInvitation({
      email: 'old@example.com',
      expiresAt: new Date(NOW.getTime() - 1000),
      createdAt: new Date(NOW.getTime() - 8 * DAY),
    });
    const open = addInvitation({ email: 'open@example.com', createdAt: NOW });
    addInvitation({ fleetId: OTHER_FLEET, email: 'elsewhere@example.com' });
    const all = await listFleetInvitations(FLEET, 1, 10);
    expect(all.total).toBe(2);
    expect(all.data.map((r) => [r.id, r.status])).toEqual([
      [open.id, 'pending'],
      [old.id, 'expired'],
    ]);
    const pending = await listFleetInvitations(FLEET, 1, 10, 'pending');
    expect(pending.total).toBe(1);
    expect(pending.data.map((r) => r.id)).toEqual([open.id]);
  });
});

describe('listDriverInvitations', () => {
  it("lists the open invitations of the driver's verified email with who pays", async () => {
    addDriver({ email: 'Ana@Example.com' });
    rows('fleets')[1]!['accountBillingEnabled'] = true;
    rows('fleets')[1]!['billingLegalName'] = 'Other Ltd';
    const card = addInvitation({ createdAt: new Date(NOW.getTime() - 2 * DAY) });
    const account = addInvitation({ fleetId: OTHER_FLEET });
    addInvitation({ status: 'revoked' });
    addInvitation({ expiresAt: new Date(NOW.getTime() - 1) });
    addInvitation({ email: 'someone@example.com' });
    const list = await listDriverInvitations(DRIVER);
    expect(list.map((v) => v.id)).toEqual([account.id, card.id]);
    expect(list[0]).toMatchObject({
      companyName: 'Other Ltd',
      operatorName: 'Charge Co',
      inviterName: 'Olga Operator',
      billing: { mode: 'account', fleetName: 'Other Fleet', invoicedTo: 'fleet' },
    });
    expect(list[1]).toMatchObject({
      companyName: 'Northwind Vans',
      billing: { mode: 'card', fleetName: null, invoicedTo: null },
    });
  });

  it('keeps an older qualifying membership as the billing fleet', async () => {
    addDriver();
    rows('fleets')[0]!['accountBillingEnabled'] = true;
    mocks.loadBillingMemberships.mockResolvedValue([
      {
        membershipId: 3,
        fleetId: 'flt_older000000',
        fleetName: 'Older Fleet',
        accountBillingEnabled: true,
        invoiceRecipient: 'member',
        optOut: false,
        createdAt: new Date('2025-01-01T00:00:00Z'),
      },
    ]);
    addInvitation();
    const [view] = await listDriverInvitations(DRIVER);
    expect(view?.billing).toEqual({
      mode: 'account',
      fleetName: 'Older Fleet',
      invoicedTo: 'member',
    });
  });

  it.each([
    ['an unverified email', { emailVerified: false }],
    ['an inactive driver', { isActive: false }],
    ['an erased driver', { erasedAt: new Date('2026-01-01T00:00:00Z') }],
  ])('lists nothing for %s', async (_label, over) => {
    addDriver(over);
    addInvitation();
    expect(await listDriverInvitations(DRIVER)).toEqual([]);
  });

  it('lists nothing while Fleets is off, failing closed', async () => {
    addDriver();
    addInvitation();
    mocks.isFleetEnabled.mockResolvedValue(false);
    expect(await listDriverInvitations(DRIVER)).toEqual([]);
    expect(mocks.isFleetEnabled).toHaveBeenCalledWith({ failClosed: true });
  });
});

describe('getInvitationByToken', () => {
  it('reads an open invitation with its email and whether the address has an account', async () => {
    const { id, raw } = addInvitation();
    await expect(getInvitationByToken(raw)).resolves.toMatchObject({
      id,
      email: 'ana@example.com',
      accountExists: false,
    });
    addDriver();
    await expect(getInvitationByToken(raw)).resolves.toMatchObject({ accountExists: true });
  });

  it.each([
    ['unknown', null],
    ['expired', { expiresAt: new Date(NOW.getTime() - 1) }],
    ['revoked', { status: 'revoked' }],
    ['used', { status: 'accepted' }],
  ])('answers INVALID_TOKEN for an %s token', async (_label, over) => {
    const { raw } = over == null ? { raw: 'f'.repeat(64) } : addInvitation(over);
    expect(await codeOf(getInvitationByToken(raw))).toMatchObject({
      statusCode: 400,
      code: 'INVALID_TOKEN',
    });
  });

  it('answers INVALID_TOKEN while Fleets is off', async () => {
    const { raw } = addInvitation();
    mocks.isFleetEnabled.mockResolvedValue(false);
    expect(await codeOf(getInvitationByToken(raw))).toMatchObject({ code: 'INVALID_TOKEN' });
  });
});

describe('acceptFleetInvitation', () => {
  it('joins the driver, closes the invitation and tells the sender', async () => {
    addDriver();
    const { id } = addInvitation();
    await expect(acceptFleetInvitation(id, DRIVER, log)).resolves.toEqual({
      id,
      status: 'accepted',
      fleetId: FLEET,
    });
    expect(invitation(id)).toMatchObject({
      status: 'accepted',
      driverId: DRIVER,
      respondedAt: NOW,
    });
    expect(members()).toEqual([expect.objectContaining({ fleetId: FLEET, driverId: DRIVER })]);
    expect(store.locks).toContainEqual({ table: 'fleet_invitations', mode: 'update', rows: 1 });
    expect(auditActions()).toEqual([
      'invitation_accepted',
      'member_added',
      'fleet_assignment_changed',
    ]);
    expect(mocks.notifyMemberJoined).toHaveBeenCalledWith(FLEET, DRIVER, log);
    expect(mocks.notifyInviter).toHaveBeenCalledWith(
      'fleet.InvitationAccepted',
      expect.objectContaining({ id, invitedByUserId: OPERATOR, driverName: 'Ana Lee' }),
      log,
    );
  });

  it('closes the invitation without a second membership for a member', async () => {
    addDriver();
    rows('fleet_drivers').push({ id: 'fd_1', fleetId: FLEET, driverId: DRIVER });
    const { id } = addInvitation();
    await acceptFleetInvitation(id, DRIVER, log);
    expect(members()).toHaveLength(1);
    expect(auditActions()).toEqual(['invitation_accepted']);
    expect(mocks.notifyMemberJoined).not.toHaveBeenCalled();
  });

  it('accepts an invitation once', async () => {
    addDriver();
    const { id } = addInvitation();
    await acceptFleetInvitation(id, DRIVER, log);
    const err = await codeOf(acceptFleetInvitation(id, DRIVER, log));
    expect(err).toMatchObject({ statusCode: 409, code: 'FLEET_INVITATION_NOT_PENDING' });
    expect(members()).toHaveLength(1);
  });

  it('refuses a pending invitation past its expiry with 409', async () => {
    addDriver();
    const { id } = addInvitation({ expiresAt: NOW });
    const err = await codeOf(acceptFleetInvitation(id, DRIVER, log));
    expect(err).toMatchObject({ statusCode: 409, code: 'FLEET_INVITATION_NOT_PENDING' });
    expect(members()).toHaveLength(0);
  });

  it("answers 404 for another driver's invitation", async () => {
    addDriver();
    const { id } = addInvitation({ email: 'someone@example.com' });
    const err = await codeOf(acceptFleetInvitation(id, DRIVER, log));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_INVITATION_NOT_FOUND' });
    expect(invitation(id)?.['status']).toBe('pending');
  });

  it.each([
    ['an unverified email', { emailVerified: false }],
    ['an inactive driver', { isActive: false }],
    ['an erased driver', { erasedAt: new Date('2026-01-01T00:00:00Z') }],
  ])('answers 404 for %s', async (_label, over) => {
    addDriver(over);
    const { id } = addInvitation();
    const err = await codeOf(acceptFleetInvitation(id, DRIVER, log));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_INVITATION_NOT_FOUND' });
    expect(members()).toHaveLength(0);
  });

  it('answers 404 while Fleets is off, failing closed', async () => {
    addDriver();
    const { id } = addInvitation();
    mocks.isFleetEnabled.mockResolvedValue(false);
    const err = await codeOf(acceptFleetInvitation(id, DRIVER, log));
    expect(err).toMatchObject({ statusCode: 404, code: 'FLEET_INVITATION_NOT_FOUND' });
    expect(mocks.isFleetEnabled).toHaveBeenCalledWith({ failClosed: true });
    expect(members()).toHaveLength(0);
  });

  it('joins through a fleet user that is still assigned and holds fleetMembers:write', async () => {
    addDriver();
    addFleetUser(FLEET_USER, FLEET, ['fleetMembers:write']);
    const { id } = addInvitation({ invitedByUserId: FLEET_USER, inviterScope: 'fleets' });
    await acceptFleetInvitation(id, DRIVER, log);
    expect(members()).toHaveLength(1);
  });

  const lostRight: Array<[string, () => Row]> = [
    ['the sender was deleted', () => ({ invitedByUserId: null })],
    [
      'the sender is inactive',
      () => {
        rows('users')[0]!['isActive'] = false;
        return {};
      },
    ],
    [
      'the sender changed access scope',
      () => {
        // Allowed under its new scope, but not the scope it invited with.
        rows('users')[0]!['accessScope'] = 'fleets';
        rows('user_fleet_assignments').push({ id: 'ufa_op', userId: OPERATOR, fleetId: FLEET });
        rows('user_permissions').push({ userId: OPERATOR, permission: 'fleetMembers:write' });
        return {};
      },
    ],
    [
      'the operator lost fleets:write',
      () => {
        store.tables['user_permissions'] = [];
        return {};
      },
    ],
    [
      'a site-restricted operator and the fleet now bills on account',
      () => {
        rows('users')[0]!['hasAllSiteAccess'] = false;
        rows('fleets')[0]!['accountBillingEnabled'] = true;
        return {};
      },
    ],
    [
      'a site-restricted operator and the fleet now has a pricing group',
      () => {
        rows('users')[0]!['hasAllSiteAccess'] = false;
        priced.add(FLEET);
        return {};
      },
    ],
    [
      'the fleet user lost its assignment',
      () => {
        addFleetUser(FLEET_USER, OTHER_FLEET, ['fleetMembers:write']);
        return { invitedByUserId: FLEET_USER, inviterScope: 'fleets' };
      },
    ],
    [
      'the fleet user lost fleetMembers:write',
      () => {
        addFleetUser(FLEET_USER, FLEET, ['fleetMembers:read']);
        return { invitedByUserId: FLEET_USER, inviterScope: 'fleets' };
      },
    ],
  ];

  it.each(lostRight)('revokes the invitation and refuses the join when %s', async (_l, setup) => {
    addDriver();
    const { id } = addInvitation(setup());
    const err = await codeOf(acceptFleetInvitation(id, DRIVER, log));
    expect(err).toMatchObject({ statusCode: 409, code: 'FLEET_INVITATION_NOT_PENDING' });
    expect(invitation(id)?.['status']).toBe('revoked');
    expect(members()).toHaveLength(0);
    expect(mocks.notifyInviter).not.toHaveBeenCalled();
  });

  it('keeps a site-restricted operator allowed on an unpriced fleet without account billing', async () => {
    addDriver();
    rows('users')[0]!['hasAllSiteAccess'] = false;
    const { id } = addInvitation();
    await acceptFleetInvitation(id, DRIVER, log);
    expect(members()).toHaveLength(1);
  });
});

describe('declineFleetInvitation', () => {
  it('declines, audits and tells the sender', async () => {
    addDriver();
    const { id } = addInvitation();
    await expect(declineFleetInvitation(id, DRIVER, log)).resolves.toEqual({
      id,
      status: 'declined',
    });
    expect(invitation(id)).toMatchObject({ status: 'declined', driverId: DRIVER });
    expect(members()).toHaveLength(0);
    expect(auditActions()).toEqual(['invitation_declined']);
    expect(mocks.notifyInviter).toHaveBeenCalledWith(
      'fleet.InvitationDeclined',
      expect.objectContaining({ id, fleetName: 'Northwind Vans' }),
      log,
    );
  });

  it("answers 404 for another driver's invitation and while Fleets is off", async () => {
    addDriver();
    const other = addInvitation({ email: 'someone@example.com' });
    expect(await codeOf(declineFleetInvitation(other.id, DRIVER, log))).toMatchObject({
      statusCode: 404,
      code: 'FLEET_INVITATION_NOT_FOUND',
    });
    const mine = addInvitation();
    mocks.isFleetEnabled.mockResolvedValue(false);
    expect(await codeOf(declineFleetInvitation(mine.id, DRIVER, log))).toMatchObject({
      statusCode: 404,
    });
    expect(invitation(mine.id)?.['status']).toBe('pending');
  });

  it('answers 409 for a closed or expired invitation', async () => {
    addDriver();
    const expired = addInvitation({ expiresAt: new Date(NOW.getTime() - 1) });
    const revoked = addInvitation({ status: 'revoked' });
    for (const { id } of [expired, revoked]) {
      expect(await codeOf(declineFleetInvitation(id, DRIVER, log))).toMatchObject({
        statusCode: 409,
        code: 'FLEET_INVITATION_NOT_PENDING',
      });
    }
    expect(invitation(expired.id)?.['status']).toBe('pending');
  });
});

describe('registerWithFleetInvitation', () => {
  const body = (token: string) => ({
    token,
    firstName: 'Ana',
    lastName: 'Lee',
    password: PASSWORD,
    language: 'zh' as const,
  });

  it('creates a verified driver of the invited email and joins the fleet', async () => {
    const { id, raw } = addInvitation({ email: 'ana@example.com' });
    await expect(registerWithFleetInvitation(body(raw), log)).resolves.toEqual({ fleetId: FLEET });
    const driver = rows('drivers')[0];
    expect(driver).toMatchObject({
      email: 'ana@example.com',
      emailVerified: true,
      passwordHash: `argon2:${PASSWORD}`,
      registrationSource: 'fleet_invite',
      language: 'zh',
      timezone: 'Europe/Madrid',
    });
    expect(invitation(id)).toMatchObject({ status: 'accepted', driverId: driver?.['id'] });
    expect(members()).toEqual([expect.objectContaining({ driverId: driver?.['id'] })]);
    expect(auditActions()).toEqual([
      'created',
      'invitation_accepted',
      'member_added',
      'fleet_assignment_changed',
    ]);
    expect(mocks.endDriverSessions).not.toHaveBeenCalled();
  });

  it('hashes the password before it looks the token up', async () => {
    const err = await codeOf(registerWithFleetInvitation(body('a'.repeat(64)), log));
    expect(err).toMatchObject({ statusCode: 400, code: 'INVALID_TOKEN' });
    expect(mocks.argonHash).toHaveBeenCalledWith(PASSWORD);
    expect(mocks.argonHash.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.isFleetEnabled.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it.each([
    ['expired', { expiresAt: new Date(NOW.getTime() - 1) }],
    ['revoked', { status: 'revoked' }],
    ['used', { status: 'accepted' }],
  ])('answers INVALID_TOKEN for a %s token and creates nobody', async (_l, over) => {
    const { raw } = addInvitation(over);
    expect(await codeOf(registerWithFleetInvitation(body(raw), log))).toMatchObject({
      statusCode: 400,
      code: 'INVALID_TOKEN',
    });
    expect(rows('drivers')).toHaveLength(0);
  });

  it('refuses while Fleets is off', async () => {
    const { raw } = addInvitation();
    mocks.isFleetEnabled.mockResolvedValue(false);
    expect(await codeOf(registerWithFleetInvitation(body(raw), log))).toMatchObject({
      code: 'INVALID_TOKEN',
    });
    expect(mocks.argonHash).toHaveBeenCalled();
    expect(rows('drivers')).toHaveLength(0);
  });

  it('works without reading the portal self-registration setting', async () => {
    const { raw } = addInvitation();
    await registerWithFleetInvitation(body(raw), log);
    expect(store.log.some((s) => s.startsWith('select:settings'))).toBe(false);
    expect(rows('drivers')).toHaveLength(1);
  });

  it('answers 409 FLEET_INVITATION_ACCOUNT_EXISTS for an address with a portal account', async () => {
    addDriver({ email: 'Ana@Example.com' });
    const { id, raw } = addInvitation();
    expect(await codeOf(registerWithFleetInvitation(body(raw), log))).toMatchObject({
      statusCode: 409,
      code: 'FLEET_INVITATION_ACCOUNT_EXISTS',
    });
    expect(invitation(id)?.['status']).toBe('pending');
    expect(members()).toHaveLength(0);
    expect(rows('drivers')[0]?.['passwordHash']).toBe('argon2:existing');
  });

  it('answers 409 when a registration of the same address committed first', async () => {
    const { id, raw } = addInvitation();
    store.onInsert = (table) => {
      if (table === 'drivers') throw Object.assign(new Error('dup'), { code: '23505' });
    };
    expect(await codeOf(registerWithFleetInvitation(body(raw), log))).toMatchObject({
      statusCode: 409,
      code: 'FLEET_INVITATION_ACCOUNT_EXISTS',
    });
    expect(invitation(id)?.['status']).toBe('pending');
  });

  it('gives a driver without portal access its first password and ends its sessions', async () => {
    addDriver({ passwordHash: null, emailVerified: false });
    rows('user_tokens').push({
      id: 'utk_1',
      driverId: DRIVER,
      type: 'portal_invite',
      revokedAt: null,
    });
    const { id, raw } = addInvitation();
    await registerWithFleetInvitation(body(raw), log);
    expect(rows('drivers')).toHaveLength(1);
    expect(rows('drivers')[0]).toMatchObject({
      passwordHash: `argon2:${PASSWORD}`,
      firstName: 'Ana',
    });
    expect(driverEmailMock.endDriverEmailLinksOfType).toHaveBeenCalledWith(
      expect.anything(),
      DRIVER,
      'portal_invite',
    );
    expect(driverEmailMock.writeDriverEmail).toHaveBeenCalledWith(
      expect.anything(),
      DRIVER,
      expect.objectContaining({ verified: true, setByOperator: false }),
    );
    expect(invitation(id)).toMatchObject({ status: 'accepted', driverId: DRIVER });
    expect(auditActions()).toContain('portal_activated');
    expect(mocks.endDriverSessions).toHaveBeenCalledWith(DRIVER);
  });

  it.each([
    ['inactive', { isActive: false }],
    ['erased', { erasedAt: new Date('2026-01-01T00:00:00Z') }],
  ])('answers INVALID_TOKEN for an %s driver without portal access', async (_l, over) => {
    addDriver({ passwordHash: null, ...over });
    const { id, raw } = addInvitation();
    expect(await codeOf(registerWithFleetInvitation(body(raw), log))).toMatchObject({
      code: 'INVALID_TOKEN',
    });
    expect(rows('drivers')[0]?.['passwordHash']).toBeNull();
    expect(invitation(id)?.['status']).toBe('pending');
  });

  it('revokes the invitation and creates nobody when the sender lost the right', async () => {
    rows('users')[0]!['isActive'] = false;
    const { id, raw } = addInvitation();
    expect(await codeOf(registerWithFleetInvitation(body(raw), log))).toMatchObject({
      code: 'INVALID_TOKEN',
    });
    expect(invitation(id)?.['status']).toBe('revoked');
    expect(rows('drivers')).toHaveLength(0);
  });

  it('refuses a weak password before anything else', async () => {
    const { raw } = addInvitation();
    const err = await codeOf(registerWithFleetInvitation({ ...body(raw), password: 'short' }, log));
    expect(err.code).toBe('WEAK_PASSWORD');
    expect(mocks.argonHash).not.toHaveBeenCalled();
  });
});

describe('normalizeInvitationEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeInvitationEmail('  A.B@Example.COM\t')).toBe('a.b@example.com');
  });
});
