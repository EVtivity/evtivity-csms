// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every list the SSE stream refreshes: the event that announces its change
// must return a key that is a prefix of the list's query key (TanStack prefix
// matching), else the list never refreshes in real time.

import { describe, it, expect } from 'vitest';
import { getQueryKeysForEvent, type CsmsEvent } from '../event-query-keys';
import {
  AUTHORIZE_ATTEMPTS_KEY,
  FINANCE_PAYMENTS_KEY,
  driverReservationsKey,
  driverSessionsKey,
  driverTokensKey,
  driverInvoicesKey,
  fleetInvoicesKey,
  fleetReservationsKey,
  fleetSessionsKey,
  siteWebPaymentsKey,
  SITES_FILTER_OPTIONS_KEY,
  SITES_LIST_KEY,
  tokenSessionsKey,
} from '../../lib/list-query-keys';

function event(eventType: string, extra: Partial<CsmsEvent> = {}): CsmsEvent {
  return {
    eventType,
    stationId: 'st-1',
    siteId: 'site-1',
    sessionId: 'ses-1',
    caseId: null,
    runId: null,
    ...extra,
  };
}

function isPrefix(prefix: readonly unknown[], key: readonly unknown[]): boolean {
  return (
    prefix.length <= key.length &&
    prefix.every((part, i) => JSON.stringify(part) === JSON.stringify(key[i]))
  );
}

const PAGE = [1, 25, {}];

const ROWS: { list: string; event: CsmsEvent; queryKey: readonly unknown[] }[] = [
  {
    list: 'Sites page',
    event: event('site.changed'),
    queryKey: [...SITES_LIST_KEY, '/v1/sites?page=1'],
  },
  {
    list: 'Sites page (sites created by an import)',
    event: event('site.changed', { siteId: null }),
    queryKey: [...SITES_LIST_KEY, '/v1/sites?page=1'],
  },
  {
    list: 'Sites page, location filter',
    event: event('site.changed'),
    queryKey: SITES_FILTER_OPTIONS_KEY,
  },
  { list: 'site page', event: event('site.changed'), queryKey: ['sites', 'site-1'] },
  ...['station.webPayments', 'station.status', 'station.configurations'].map((type) => ({
    list: `site QR Codes tab, dynamic QR status (${type})`,
    event: event(type),
    queryKey: [...siteWebPaymentsKey('site-1'), '/v1/sites/site-1/web-payments?page=1'],
  })),
  {
    list: 'station Dynamic QR Codes card',
    event: event('station.webPayments'),
    queryKey: ['stations', 'st-1', 'web-payments'],
  },
  {
    list: 'station Authorize Log tab',
    event: event('authorize.attempt'),
    queryKey: [AUTHORIZE_ATTEMPTS_KEY, '/v1/authorize-attempts?stationId=CS-1'],
  },
  {
    list: 'token Authorize Log tab (token change)',
    event: event('token.changed'),
    queryKey: [AUTHORIZE_ATTEMPTS_KEY, '/v1/authorize-attempts?matchedTokenId=t-1'],
  },
  {
    list: 'driver Sessions tab',
    event: event('session.ended'),
    queryKey: [...driverSessionsKey('drv-1'), '/v1/drivers/drv-1/sessions?page=1'],
  },
  {
    list: 'token Sessions tab',
    event: event('session.updated'),
    queryKey: [...tokenSessionsKey('tok-1'), '/v1/tokens/tok-1/sessions?page=1'],
  },
  {
    list: 'fleet Sessions tab',
    event: event('session.started'),
    queryKey: [...fleetSessionsKey('flt-1'), ...PAGE, {}],
  },
  {
    list: 'driver Reservations tab',
    event: event('reservation.changed'),
    queryKey: [...driverReservationsKey('drv-1'), ...PAGE],
  },
  {
    list: 'fleet Reservations tab',
    event: event('reservation.changed'),
    queryKey: [...fleetReservationsKey('flt-1'), ...PAGE],
  },
  {
    list: 'driver Tokens tab',
    event: event('token.changed'),
    queryKey: driverTokensKey('drv-1'),
  },
  {
    list: 'Payments page (session end)',
    event: event('session.ended'),
    queryKey: [...FINANCE_PAYMENTS_KEY, '/v1/finance/payments?page=1'],
  },
  {
    list: 'Payments page (payment settled)',
    event: event('payment.settled'),
    queryKey: [...FINANCE_PAYMENTS_KEY, '/v1/finance/payments?page=1'],
  },
  {
    list: 'station Events tab',
    event: event('station.event'),
    queryKey: ['stations', 'st-1', 'events', 1, 25],
  },
  {
    list: 'Dashboard Security Events card',
    event: event('station.securityEvent'),
    queryKey: ['dashboard', 'security-events', '7d', null, null, 1, 10],
  },
  {
    list: 'session detail (pre-authorization failed)',
    event: event('payment.preAuthFailed'),
    queryKey: ['sessions', 'ses-1'],
  },
  {
    list: 'station Firmware tab',
    event: event('station.firmware'),
    queryKey: ['stations', 'st-1', 'firmware-history', 1, 25, {}],
  },
  {
    list: 'station Configurations tab',
    event: event('station.configurations'),
    queryKey: ['stations', 'st-1', 'configurations', 1, 25, ''],
  },
  {
    list: 'station Monitoring Rules table',
    event: event('station.monitoringRules'),
    queryKey: ['stations', 'st-1', 'monitoring-rules', 1, 25, {}],
  },
  {
    list: 'session detail and its meter values (OCPP 1.6 meter values)',
    event: event('session.updated'),
    queryKey: ['sessions', 'ses-1', 'meter-values', '/v1/sessions/ses-1/meter-values?page=1'],
  },
  ...(['email', 'sms', 'push'] as const).map((channel) => ({
    list: `${channel} log tab`,
    event: event('notification.logged', { channel }),
    queryKey: [`${channel}-logs`, '/v1/notifications?page=1'],
  })),
  {
    list: 'Worker Logs page',
    event: event('access.log', { category: 'worker' }),
    queryKey: ['worker-logs', '/v1/worker-logs?page=1'],
  },
  {
    list: 'Audit page',
    event: event('audit.changed'),
    queryKey: ['audit-global', 'page=1&limit=25'],
  },
  {
    list: 'History tab of an entity',
    event: event('audit.changed'),
    queryKey: ['audit', 'station', 'st-1', 1, 25, [], ''],
  },
  {
    list: 'Invoices page',
    event: event('invoice.changed'),
    queryKey: ['invoices', 'list', '/v1/invoices?page=1'],
  },
  {
    list: 'driver Invoices tab',
    event: event('invoice.changed'),
    queryKey: [...driverInvoicesKey('drv-1'), 1, 25, {}],
  },
  {
    list: 'fleet invoice list',
    event: event('invoice.changed'),
    queryKey: [...fleetInvoicesKey('flt-1'), 1, 25, 'all', {}],
  },
  {
    list: 'invoice payments card (ledger)',
    event: event('ledger.changed'),
    queryKey: ['invoices', 'inv-1', 'payments'],
  },
  {
    list: 'Payments page (ledger)',
    event: event('ledger.changed'),
    queryKey: [...FINANCE_PAYMENTS_KEY, '/v1/finance/payments?page=1'],
  },
  {
    list: 'roaming partner sync log',
    event: event('roaming.syncLog'),
    queryKey: ['ocpi-sync-log', '/v1/ocpi/sync-log?page=1'],
  },
  {
    list: 'Payment Terminals page',
    event: event('paymentTerminal.changed', { terminalId: 'pt-1' }),
    queryKey: ['payment-terminals', '/v1/payment-terminals?page=1'],
  },
  {
    list: 'payment terminal page',
    event: event('paymentTerminal.changed', { terminalId: 'pt-1' }),
    // paymentTerminalKey('pt-1') (payment-terminal-types.ts loads UI code).
    queryKey: ['payment-terminals', 'pt-1'],
  },
  {
    list: 'payment terminals of a station',
    event: event('paymentTerminal.changed', { terminalId: 'pt-1' }),
    queryKey: ['payment-terminals', 'station', 'sta-1', '/v1/payment-terminals?stationId=sta-1'],
  },
  {
    list: 'payment terminal Payments tab',
    event: event('paymentTerminal.transactionChanged', { terminalId: 'pt-1' }),
    // paymentTerminalKey('pt-1') + 'transactions' (payment-terminal-types.ts loads UI code).
    queryKey: [
      'payment-terminals',
      'pt-1',
      'transactions',
      '/v1/payment-terminals/pt-1/transactions?page=1',
    ],
  },
];

describe('SSE refresh coverage of every list', () => {
  it.each(ROWS)('$list refreshes on $event.eventType', ({ event: e, queryKey }) => {
    const keys = getQueryKeysForEvent(e);
    expect(keys.some((k) => isPrefix(k, queryKey))).toBe(true);
  });

  it('a webhook notification refreshes the webhook log, a log one no tab', () => {
    expect(getQueryKeysForEvent(event('notification.logged', { channel: 'webhook' }))).toEqual([
      ['webhook-logs'],
    ]);
    expect(getQueryKeysForEvent(event('notification.logged', { channel: 'log' }))).toEqual([]);
  });

  it('no event invalidates the removed transactions key', () => {
    for (const { event: e } of ROWS) {
      expect(getQueryKeysForEvent(e)).not.toContainEqual(['transactions']);
    }
  });
});
