// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { announceCsmsEvent } = vi.hoisted(() => ({ announceCsmsEvent: vi.fn() }));
vi.mock('@evtivity/lib/csms-event-announcer', () => ({ announceCsmsEvent }));

const { announceTerminalChange } = await import('../lib/payment-terminal-events.js');

const notice = (siteId: string | null) => ({
  eventType: 'paymentTerminal.changed',
  terminalId: 'pt_1',
  siteId,
  stationId: null,
  sessionId: null,
});

beforeEach(() => announceCsmsEvent.mockClear());

describe('announceTerminalChange', () => {
  it('sends one notice when the site stayed, with IDs only', () => {
    announceTerminalChange('pt_1', 'sit_a', 'sit_a');
    expect(announceCsmsEvent.mock.calls).toEqual([
      ['paymentTerminal.changed:pt_1:sit_a', notice('sit_a')],
    ]);
  });

  it('tells the site the terminal left and the one it joined, each under its own key', () => {
    announceTerminalChange('pt_1', 'sit_a', 'sit_b');
    expect(announceCsmsEvent.mock.calls).toEqual([
      ['paymentTerminal.changed:pt_1:sit_a', notice('sit_a')],
      ['paymentTerminal.changed:pt_1:sit_b', notice('sit_b')],
    ]);
  });

  it('names no site for a terminal without one', () => {
    announceTerminalChange('pt_1', null);
    expect(announceCsmsEvent.mock.calls).toEqual([['paymentTerminal.changed:pt_1:', notice(null)]]);
  });
});

describe('the writer of payment_terminals', () => {
  const source = readFileSync(new URL('../lib/payment-terminals.ts', import.meta.url), 'utf8');

  it.each([
    'createTerminal',
    'updateTerminal',
    'pairTerminal',
    'unpairTerminal',
    'setTerminalStatus',
    'recordTerminalDeviceStatus',
    'deleteTerminal',
  ])('%s announces the change', (name) => {
    const start = source.indexOf(`export async function ${name}(`);
    expect(start).toBeGreaterThan(0);
    expect(source.slice(start, source.indexOf('\n}\n', start))).toContain(
      'announceTerminalChange(',
    );
  });
});
