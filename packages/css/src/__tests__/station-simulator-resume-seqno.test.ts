// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A simulator process restart resumes the active css_transactions rows: the transaction goes on
// with the seqNo after the last one it sent, never at 1 again (seen after a 3-minute OCPP outage), and
// every TransactionEvent stores the highest seqNo so the next restart finds it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeHarness, silenceConsole, stubSql } from './sim-harness.js';

beforeEach(() => {
  silenceConsole();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('seqNo after a simulator restart', () => {
  it('continues the sequence of a resumed transaction and stores each sent seqNo', async () => {
    const stored: Array<{ txId: unknown; seqNo: unknown }> = [];
    const sql = stubSql((q, values) => {
      if (q.includes('SELECT transaction_id, meter_start_wh, id_token')) {
        return [{ transaction_id: 'tx-resumed', meter_start_wh: 0, id_token: 'RFID-1' }];
      }
      if (q.includes('token_type, seq_no') && !q.includes('preserved_at')) {
        return [
          {
            evse_id: 1,
            transaction_id: 'tx-resumed',
            id_token: 'RFID-1',
            token_type: 'ISO14443',
            seq_no: 41,
          },
        ];
      }
      if (q.includes('SET seq_no = GREATEST(seq_no,')) {
        stored.push({ seqNo: values[0], txId: values[2] });
      }
      return undefined;
    });
    const h = await makeHarness({ protocol: 'ocpp2.1', sql, boot: true });
    h.sendCall.mockClear();

    await h.sim.stopCharging(1);

    const events = h.sent('TransactionEvent');
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) {
      expect((e['transactionInfo'] as Record<string, unknown>)['transactionId']).toBe('tx-resumed');
      expect(e['seqNo']).toBeGreaterThan(41);
    }
    const first = events[0]?.['seqNo'] as number;
    expect(first).toBe(42);
    expect(stored).toContainEqual({ seqNo: 42, txId: 'tx-resumed' });
  });
});
