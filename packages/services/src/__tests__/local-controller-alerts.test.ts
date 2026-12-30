// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  dispatch: vi.fn((..._args: unknown[]) => Promise.resolve()),
  queries: [] as Array<{ text: string; values: unknown[] }>,
  place: [] as Record<string, unknown>[],
  recipients: [] as Record<string, unknown>[],
  fail: false,
}));

vi.mock('@evtivity/database', () => ({
  client: (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    state.queries.push({ text, values });
    if (state.fail) return Promise.reject(new Error('db down'));
    if (text.includes('FROM charging_stations')) return Promise.resolve(state.place);
    return Promise.resolve(state.recipients);
  },
}));

vi.mock('@evtivity/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    dispatchSystemNotification: state.dispatch,
    roleCeilings: actual.roleCeilings,
    withinRoleCeilings: actual.withinRoleCeilings,
  };
});

const {
  notifyLocalControllerOperators,
  LOCAL_CONTROLLER_UNREGISTERED_EVENT,
  LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT,
} = await import('../local-controller-alerts.js');

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe('notifyLocalControllerOperators', () => {
  beforeEach(() => {
    state.dispatch.mockClear();
    log.warn.mockClear();
    state.queries = [];
    state.fail = false;
    state.place = [{ station_id: 'CS-FAKE', site_id: 'sit_1', site_name: 'Depot North' }];
    state.recipients = [
      {
        id: 'usr_1',
        email: 'ops@example.com',
        phone: null,
        first_name: 'Ana',
        last_name: 'Ops',
        language: 'de',
        timezone: 'Europe/Berlin',
        all_sites: false,
        site_ids: ['sit_1'],
      },
      // At another site: not asked.
      { id: 'usr_2', email: 'other@example.com', all_sites: false, site_ids: ['sit_2'] },
    ];
  });

  it('names the event types', () => {
    expect(LOCAL_CONTROLLER_UNREGISTERED_EVENT).toBe('localController.Unregistered');
    expect(LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT).toBe('localController.CertificateExpiring');
  });

  it('sends to users who may write stations at the station site, with its name', async () => {
    const sent = await notifyLocalControllerOperators(
      LOCAL_CONTROLLER_UNREGISTERED_EVENT,
      'sta_1',
      {},
      log,
      ['/t'],
    );
    expect(sent).toBe(1);
    const recipientQuery = state.queries.find((q) => q.text.includes('FROM users'));
    expect(recipientQuery?.values).toEqual(['stations:write']);
    expect(state.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      'localController.Unregistered',
      expect.objectContaining({ userId: 'usr_1', email: 'ops@example.com', language: 'de' }),
      { stationId: 'CS-FAKE', siteName: 'Depot North' },
      ['/t'],
    );
  });

  it('sends nothing to a Finance Manager or fleet user with a stale stations:write row (AZ-I2)', async () => {
    const base = state.recipients[0] ?? {};
    state.recipients = [
      { ...base, id: 'usr_fin', role_name: 'finance_manager', access_scope: 'sites' },
      { ...base, id: 'usr_fleet', role_name: 'operator', access_scope: 'fleets' },
      { ...base, id: 'usr_ops', role_name: 'operator', access_scope: 'sites' },
    ];
    const sent = await notifyLocalControllerOperators(
      LOCAL_CONTROLLER_UNREGISTERED_EVENT,
      'sta_1',
      {},
      log,
      ['/t'],
    );
    expect(sent).toBe(1);
    expect(state.dispatch).toHaveBeenCalledOnce();
    expect(state.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      'localController.Unregistered',
      expect.objectContaining({ userId: 'usr_ops' }),
      expect.anything(),
      ['/t'],
    );
  });

  it('sends nothing for an unknown station', async () => {
    state.place = [];
    expect(
      await notifyLocalControllerOperators(LOCAL_CONTROLLER_UNREGISTERED_EVENT, 'x', {}, log, []),
    ).toBe(0);
    expect(state.dispatch).not.toHaveBeenCalled();
  });

  it('logs and goes on when the database fails', async () => {
    state.fail = true;
    expect(
      await notifyLocalControllerOperators(LOCAL_CONTROLLER_UNREGISTERED_EVENT, 'x', {}, log, []),
    ).toBe(0);
    expect(log.warn).toHaveBeenCalled();
  });
});
