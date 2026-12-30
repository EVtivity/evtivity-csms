// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import pino from 'pino';
import {
  CommandQueueTimeoutError,
  CommandReplacedError,
  CommandReplyLostError,
  CommandTimeoutError,
  MessageCorrelator,
} from '../server/message-correlator.js';
import { createSessionState } from '../server/session-state.js';
import type { CallResult, CallError } from '@evtivity/ocpp-protocol/protocol/message-types';

const logger = pino({ level: 'silent' });

function mockWs() {
  return {
    send: vi.fn((_data: string, cb?: (err?: Error) => void) => {
      if (cb != null) cb();
    }),
    close: vi.fn(),
    on: vi.fn(),
    ping: vi.fn(),
  } as unknown as import('ws').default;
}

describe('MessageCorrelator', () => {
  let correlator: MessageCorrelator;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('sendCall', () => {
    it('resolves with response payload on CALLRESULT', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      // Extract the messageId from the sent message
      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      // Simulate CALLRESULT
      const callResult: CallResult = [3, messageId, { status: 'Accepted' }];
      correlator.handleResponse(session, callResult);

      const result = await promise;
      expect(result).toEqual({ status: 'Accepted' });
    });

    it('rejects with error on CALLERROR', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      const callError: CallError = [4, messageId, 'InternalError', 'Something went wrong', {}];
      correlator.handleResponse(session, callError);

      await expect(promise).rejects.toThrow('CALLERROR InternalError: Something went wrong');
    });

    it('rejects on timeout', async () => {
      correlator = new MessageCorrelator(logger, 1000);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      vi.advanceTimersByTime(1001);

      await expect(promise).rejects.toThrow('Timeout waiting for response to Reset');
      await expect(promise).rejects.toBeInstanceOf(CommandTimeoutError);
      expect(session.pendingMessages.size).toBe(0);
    });

    it('rejects on ws.send error', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = {
        send: vi.fn((_data: string, cb?: (err?: Error) => void) => {
          if (cb != null) cb(new Error('Send failed'));
        }),
        close: vi.fn(),
        on: vi.fn(),
        ping: vi.fn(),
      } as unknown as import('ws').default;
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      await expect(promise).rejects.toThrow('Send failed');
      expect(session.pendingMessages.size).toBe(0);
    });
  });

  describe('handleResponse', () => {
    it('returns false for unknown messageId', () => {
      correlator = new MessageCorrelator(logger);
      const session = createSessionState('CS-001');

      const callResult: CallResult = [3, 'unknown-id', { status: 'Accepted' }];
      const handled = correlator.handleResponse(session, callResult);

      expect(handled).toBe(false);
    });

    it('returns true for known messageId', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      const callResult: CallResult = [3, messageId, { status: 'Accepted' }];
      const handled = correlator.handleResponse(session, callResult);

      expect(handled).toBe(true);
      await promise;
    });

    it('resolves when the action is not in the response registry (no schema to check)', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      // An action with no registry entry skips validation and resolves as-is.
      const promise = correlator.sendCall(ws, session, 'ActionWithNoRegistryEntry', {});

      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      const callResult: CallResult = [3, messageId, { anything: 'goes' }];
      const handled = correlator.handleResponse(session, callResult);

      expect(handled).toBe(true);
      await expect(promise).resolves.toEqual({ anything: 'goes' });
    });

    it('rejects when a CALLRESULT payload fails response schema validation', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      // Reset's response schema requires a valid `status` enum; an invalid
      // value must be rejected, not resolved.
      const callResult: CallResult = [3, messageId, { status: 'NotARealResetStatus' }];
      const handled = correlator.handleResponse(session, callResult);

      expect(handled).toBe(true);
      await expect(promise).rejects.toThrow(
        'Invalid CALLRESULT for Reset: response payload failed schema validation',
      );
      await expect(promise).rejects.toBeInstanceOf(CommandReplyLostError);
      expect(session.pendingMessages.size).toBe(0);
    });

    it('validates against the ocpp1.6 registry for 1.6 sessions', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001', 'ocpp1.6');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Hard' });

      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      const callResult: CallResult = [3, messageId, { status: 'Accepted' }];
      correlator.handleResponse(session, callResult);

      await expect(promise).resolves.toEqual({ status: 'Accepted' });
    });

    it('validates against the ocpp2.0.1 registry for 2.0.1 sessions', async () => {
      // A negative monitor id is valid in 2.0.1; 2.1 added a minimum of 0.
      const reply = { clearMonitoringResult: [{ id: -1, status: 'Accepted' }] };
      const results: Record<string, unknown> = {};
      for (const protocol of ['ocpp2.0.1', 'ocpp2.1']) {
        correlator = new MessageCorrelator(logger);
        const ws = mockWs();
        const session = createSessionState('CS-001', protocol);
        const promise = correlator.sendCall(ws, session, 'ClearVariableMonitoring', { id: [-1] });
        const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
        correlator.handleResponse(session, [3, sentData[1] as string, reply]);
        results[protocol] = await promise.then(
          () => 'resolved',
          () => 'rejected',
        );
      }

      expect(results).toEqual({ 'ocpp2.0.1': 'resolved', 'ocpp2.1': 'rejected' });
    });

    it('clears timeout on successful response', async () => {
      correlator = new MessageCorrelator(logger, 5000);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });

      const sentData = JSON.parse(vi.mocked(ws.send).mock.calls[0]?.[0] as string) as unknown[];
      const messageId = sentData[1] as string;

      const callResult: CallResult = [3, messageId, { status: 'Accepted' }];
      correlator.handleResponse(session, callResult);
      await promise;

      // Advancing past the timeout should not cause an error
      vi.advanceTimersByTime(6000);
      expect(session.pendingMessages.size).toBe(0);
    });
  });

  describe('clearPending', () => {
    it('rejects all pending messages with Connection closed error', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const promise1 = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const promise2 = correlator.sendCall(ws, session, 'Heartbeat', {});

      // One outstanding CALL, the second waits in the queue.
      expect(session.pendingMessages.size).toBe(1);

      correlator.clearPending(session);

      await expect(promise1).rejects.toThrow('Connection closed');
      await expect(promise2).rejects.toThrow('Connection closed');
      // The sent CALL lost its reply; the queued one never left.
      await expect(promise1).rejects.toBeInstanceOf(CommandReplyLostError);
      await expect(promise2).rejects.not.toBeInstanceOf(CommandReplyLostError);
      expect(session.pendingMessages.size).toBe(0);
      expect(ws.send).toHaveBeenCalledTimes(1);
    });

    it('handles empty pending map gracefully', () => {
      correlator = new MessageCorrelator(logger);
      const session = createSessionState('CS-001');

      correlator.clearPending(session);
      expect(session.pendingMessages.size).toBe(0);
    });

    it('rejects a CALL made after the session closed without sending it', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      correlator.clearPending(session);

      await expect(correlator.sendCall(ws, session, 'Reset', {})).rejects.toThrow(
        'Connection closed',
      );
      expect(ws.send).not.toHaveBeenCalled();
    });
  });

  describe('one outstanding CALL per station', () => {
    function sentId(ws: import('ws').default, index: number): string {
      const sent = JSON.parse(vi.mocked(ws.send).mock.calls[index]?.[0] as string) as unknown[];
      return sent[1] as string;
    }

    function sentAction(ws: import('ws').default, index: number): string {
      const sent = JSON.parse(vi.mocked(ws.send).mock.calls[index]?.[0] as string) as unknown[];
      return sent[2] as string;
    }

    it('sends the next CALL only after the previous one got its CALLRESULT, in FIFO order', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const first = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const second = correlator.sendCall(ws, session, 'ClearCache', {});
      const third = correlator.sendCall(ws, session, 'GetLocalListVersion', {});
      expect(ws.send).toHaveBeenCalledTimes(1);

      correlator.handleResponse(session, [3, sentId(ws, 0), { status: 'Accepted' }]);
      await expect(first).resolves.toEqual({ status: 'Accepted' });
      await vi.waitFor(() => {
        expect(ws.send).toHaveBeenCalledTimes(2);
      });
      expect(sentAction(ws, 1)).toBe('ClearCache');

      correlator.handleResponse(session, [3, sentId(ws, 1), { status: 'Accepted' }]);
      await expect(second).resolves.toEqual({ status: 'Accepted' });
      await vi.waitFor(() => {
        expect(ws.send).toHaveBeenCalledTimes(3);
      });
      expect(sentAction(ws, 2)).toBe('GetLocalListVersion');

      correlator.handleResponse(session, [3, sentId(ws, 2), { versionNumber: 1 }]);
      await expect(third).resolves.toEqual({ versionNumber: 1 });
    });

    it('sends the next CALL after a CALLERROR', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const first = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const second = correlator.sendCall(ws, session, 'ClearCache', {});

      correlator.handleResponse(session, [4, sentId(ws, 0), 'InternalError', 'boom', {}]);
      await expect(first).rejects.toThrow('CALLERROR InternalError');
      await vi.waitFor(() => {
        expect(ws.send).toHaveBeenCalledTimes(2);
      });
      correlator.handleResponse(session, [3, sentId(ws, 1), { status: 'Accepted' }]);
      await expect(second).resolves.toEqual({ status: 'Accepted' });
    });

    it('sends the next CALL after a send failure', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      vi.mocked(ws.send).mockImplementationOnce(((_d: string, cb?: (err?: Error) => void) => {
        if (cb != null) cb(new Error('socket gone'));
      }) as never);
      const session = createSessionState('CS-001');

      const first = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const second = correlator.sendCall(ws, session, 'ClearCache', {});

      await expect(first).rejects.toThrow('socket gone');
      await vi.waitFor(() => {
        expect(ws.send).toHaveBeenCalledTimes(2);
      });
      correlator.handleResponse(session, [3, sentId(ws, 1), { status: 'Accepted' }]);
      await expect(second).resolves.toEqual({ status: 'Accepted' });
    });

    it('measures the response timeout from the actual send', async () => {
      correlator = new MessageCorrelator(logger, 1000);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const first = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const second = correlator.sendCall(ws, session, 'ClearCache', {});
      const secondOutcome = second.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );

      // The first CALL is answered after 800 ms, so the second is sent then.
      await vi.advanceTimersByTimeAsync(800);
      correlator.handleResponse(session, [3, sentId(ws, 0), { status: 'Accepted' }]);
      await first;
      await vi.advanceTimersByTimeAsync(0);
      expect(ws.send).toHaveBeenCalledTimes(2);

      // 900 ms after its send (1700 ms after its enqueue) it is still waiting.
      await vi.advanceTimersByTimeAsync(900);
      correlator.handleResponse(session, [3, sentId(ws, 1), { status: 'Accepted' }]);
      await expect(secondOutcome).resolves.toEqual({ value: { status: 'Accepted' } });
    });

    it('sends the next CALL after the previous one timed out', async () => {
      correlator = new MessageCorrelator(logger, 1000);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const first = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const firstOutcome = first.catch((error: unknown) => error);
      // Queued after 500 ms, so its own wait limit is not reached when the
      // first CALL times out at 1000 ms.
      await vi.advanceTimersByTimeAsync(500);
      const second = correlator.sendCall(ws, session, 'ClearCache', {});

      await vi.advanceTimersByTimeAsync(500);
      expect(await firstOutcome).toBeInstanceOf(CommandTimeoutError);
      await vi.advanceTimersByTimeAsync(0);
      expect(ws.send).toHaveBeenCalledTimes(2);

      correlator.handleResponse(session, [3, sentId(ws, 1), { status: 'Accepted' }]);
      await expect(second).resolves.toEqual({ status: 'Accepted' });
    });

    it('rejects a CALL that waited the whole timeout without sending it', async () => {
      correlator = new MessageCorrelator(logger, 1000);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      // All three at once: the first times out at 1000 ms and hands the lane
      // to the second, while the third has then waited its whole limit.
      const first = correlator.sendCall(ws, session, 'Reset', { type: 'Immediate' });
      const firstOutcome = first.catch((error: unknown) => error);
      const second = correlator.sendCall(ws, session, 'ClearCache', {});
      const third = correlator.sendCall(ws, session, 'GetLocalListVersion', {});
      const thirdOutcome = third.catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(1000);
      expect(await firstOutcome).toBeInstanceOf(CommandTimeoutError);
      const thirdError = await thirdOutcome;
      expect(thirdError).toBeInstanceOf(CommandQueueTimeoutError);
      expect(thirdError).not.toBeInstanceOf(CommandTimeoutError);
      // The third was never sent.
      expect(ws.send).toHaveBeenCalledTimes(2);
      expect(sentAction(ws, 1)).toBe('ClearCache');

      correlator.handleResponse(session, [3, sentId(ws, 1), { status: 'Accepted' }]);
      await expect(second).resolves.toEqual({ status: 'Accepted' });

      // The lane is free again: the next CALL goes out at once.
      const fourth = correlator.sendCall(ws, session, 'ClearCache', {});
      expect(ws.send).toHaveBeenCalledTimes(3);
      correlator.handleResponse(session, [3, sentId(ws, 2), { status: 'Accepted' }]);
      await expect(fourth).resolves.toEqual({ status: 'Accepted' });
    });

    it('runs onSend when the CALL is sent, after it waited, and never for an unsent CALL', async () => {
      correlator = new MessageCorrelator(logger, 1000);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const order: string[] = [];
      const onSend = (name: string) => ({
        onSend: () => {
          order.push(`${name}:${String(vi.mocked(ws.send).mock.calls.length)}`);
        },
      });

      const first = correlator.sendCall(ws, session, 'Reset', {}, onSend('first'));
      const second = correlator.sendCall(ws, session, 'ClearCache', {}, onSend('second'));
      const secondOutcome = second.catch((error: unknown) => error);
      const third = correlator.sendCall(ws, session, 'GetLocalListVersion', {}, onSend('third'));
      const thirdOutcome = third.catch((error: unknown) => error);
      // Only the first went out, and its hook ran right before the write.
      expect(order).toEqual(['first:0']);

      correlator.handleResponse(session, [3, sentId(ws, 0), { status: 'Accepted' }]);
      await first;
      await vi.waitFor(() => {
        expect(order).toEqual(['first:0', 'second:1']);
      });

      await vi.advanceTimersByTimeAsync(1000);
      expect(await thirdOutcome).toBeInstanceOf(CommandQueueTimeoutError);
      expect(await secondOutcome).toBeInstanceOf(CommandTimeoutError);
      // The third was never sent, so its hook never ran.
      expect(order).toEqual(['first:0', 'second:1']);
    });

    it('tells onSend the message id, the action and the payload of the frame it writes', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const onSend = vi.fn();
      const call = correlator.sendCall(ws, session, 'Reset', {}, { onSend });
      expect(onSend).toHaveBeenCalledExactlyOnceWith(sentId(ws, 0), 'Reset', {});
      correlator.handleResponse(session, [3, sentId(ws, 0), { status: 'Accepted' }]);
      await call;
    });

    it('sends the CALL when the onSend hook throws', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');

      const call = correlator.sendCall(
        ws,
        session,
        'Reset',
        {},
        {
          onSend: () => {
            throw new Error('log failed');
          },
        },
      );
      expect(ws.send).toHaveBeenCalledTimes(1);
      correlator.handleResponse(session, [3, sentId(ws, 0), { status: 'Accepted' }]);
      await expect(call).resolves.toEqual({ status: 'Accepted' });
    });

    it('keeps one lane per session', async () => {
      correlator = new MessageCorrelator(logger);
      const wsA = mockWs();
      const wsB = mockWs();
      const sessionA = createSessionState('CS-A');
      const sessionB = createSessionState('CS-B');

      void correlator.sendCall(wsA, sessionA, 'Reset', {}).catch(() => undefined);
      void correlator.sendCall(wsB, sessionB, 'Reset', {}).catch(() => undefined);

      expect(wsA.send).toHaveBeenCalledTimes(1);
      expect(wsB.send).toHaveBeenCalledTimes(1);
      correlator.clearPending(sessionA);
      correlator.clearPending(sessionB);
    });
  });

  // Issue 76 queue fix: load management limits carry a
  // replace key. A queued limit is replaced by a newer one for the same key,
  // keyed CALLs have no queue age limit and wait behind every other CALL.
  describe('replaceable limits (issue 76 queue fix)', () => {
    type Ws = import('ws').default;
    const frames = (ws: Ws): unknown[][] =>
      vi.mocked(ws.send).mock.calls.map((c) => JSON.parse(c[0] as string) as unknown[]);
    const sentPayloads = (ws: Ws): unknown[] => frames(ws).map((f) => f[3]);
    const answerLast = (session: ReturnType<typeof createSessionState>, ws: Ws): void => {
      const last = frames(ws).at(-1);
      correlator.handleResponse(session, [3, last?.[1] as string, { status: 'Accepted' }]);
    };
    const limit = (n: number): Record<string, unknown> => ({ n });
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    };

    it('Q2: replaces a queued keyed CALL in place with the newer payload; the older caller gets CommandReplacedError', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const hooks: string[] = [];
      const older = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:1',
        onSend: () => hooks.push('older'),
      });
      const other = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2), {
        replaceKey: 'lm:2',
      });
      const newer = correlator.sendCall(ws, session, 'SetChargingProfile', limit(3), {
        replaceKey: 'lm:1',
        onSend: () => hooks.push('newer'),
      });
      await expect(older).rejects.toBeInstanceOf(CommandReplacedError);
      answerLast(session, ws);
      await inFlight;
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      // The newer value went out at the older one's place, ahead of lm:2.
      expect(sentPayloads(ws)[1]).toEqual(limit(3));
      answerLast(session, ws);
      await expect(newer).resolves.toEqual({ status: 'Accepted' });
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(3));
      expect(sentPayloads(ws)[2]).toEqual(limit(2));
      answerLast(session, ws);
      await other;
      expect(sentPayloads(ws)).not.toContainEqual(limit(1));
      // The sent marker hook of the replaced CALL never runs; the newer one's does.
      expect(hooks).toEqual(['newer']);
    });

    // D7: a clear of a profile never overtakes a queued set of it.
    it('D7: an unkeyed ClearChargingProfile queues behind a queued keyed set, never ahead of it', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(
        ws,
        session,
        'SetChargingProfile',
        { profile: 7 },
        {
          replaceKey: 'lm:profile:7',
        },
      );
      const set8 = correlator.sendCall(
        ws,
        session,
        'SetChargingProfile',
        { profile: 8 },
        {
          replaceKey: 'lm:profile:8',
        },
      );
      const clear8 = correlator.sendCall(ws, session, 'ClearChargingProfile', {
        chargingProfileId: 8,
      });
      const reset = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      for (let sent = 1; sent <= 4; sent += 1) {
        await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(sent));
        answerLast(session, ws);
        await settle();
      }
      await Promise.all([inFlight, set8, clear8, reset]);
      // Other commands still go ahead (Q4); the clear follows the set of profile 8.
      expect(sentPayloads(ws)).toEqual([
        { profile: 7 },
        { type: 'OnIdle' },
        { profile: 8 },
        { chargingProfileId: 8 },
      ]);
    });

    it('D7: a keyed clear takes the queue place of a queued set of the same profile', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const set8 = correlator.sendCall(
        ws,
        session,
        'SetChargingProfile',
        { profile: 8 },
        {
          replaceKey: 'lm:profile:8',
        },
      );
      const set9 = correlator.sendCall(
        ws,
        session,
        'SetChargingProfile',
        { profile: 9 },
        {
          replaceKey: 'lm:profile:9',
        },
      );
      const clear8 = correlator.sendCall(
        ws,
        session,
        'ClearChargingProfile',
        {
          chargingProfileId: 8,
        },
        { replaceKey: 'lm:profile:8' },
      );
      await expect(set8).rejects.toBeInstanceOf(CommandReplacedError);
      answerLast(session, ws);
      await inFlight;
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      expect(frames(ws)[1]?.[2]).toBe('ClearChargingProfile');
      answerLast(session, ws);
      await clear8;
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(3));
      answerLast(session, ws);
      await set9;
      expect(sentPayloads(ws)).toEqual([
        { type: 'OnIdle' },
        { chargingProfileId: 8 },
        { profile: 9 },
      ]);
    });

    // Replacing in place would send the newer limit ahead of a
    // profile message made before it, and a clear could then remove it.
    it('Q2: a replaced keyed limit never goes out ahead of a profile message queued after the replaced one', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const older = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:profile:8',
      });
      const other = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2), {
        replaceKey: 'lm:profile:9',
      });
      const clear = correlator.sendCall(ws, session, 'ClearChargingProfile', {
        chargingProfilePurpose: 'TxDefaultProfile',
      });
      const newer = correlator.sendCall(ws, session, 'SetChargingProfile', limit(3), {
        replaceKey: 'lm:profile:8',
      });
      await expect(older).rejects.toBeInstanceOf(CommandReplacedError);
      for (let sent = 1; sent <= 4; sent += 1) {
        await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(sent));
        answerLast(session, ws);
        await settle();
      }
      await Promise.all([inFlight, other, clear, newer]);
      expect(sentPayloads(ws)).toEqual([
        { type: 'OnIdle' },
        limit(2),
        { chargingProfilePurpose: 'TxDefaultProfile' },
        limit(3),
      ]);
      // Still one queued CALL per key (I9): the older value never went out.
      expect(sentPayloads(ws)).not.toContainEqual(limit(1));
    });

    it('Q2: a replaced keyed limit keeps its place when no profile message of another sender waits behind it', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const older = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:profile:8',
      });
      const other = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2), {
        replaceKey: 'lm:profile:9',
      });
      const trigger = correlator.sendCall(ws, session, 'TriggerMessage', {
        requestedMessage: 'MeterValues',
      });
      const newer = correlator.sendCall(ws, session, 'SetChargingProfile', limit(3), {
        replaceKey: 'lm:profile:8',
      });
      await expect(older).rejects.toBeInstanceOf(CommandReplacedError);
      for (let sent = 1; sent <= 4; sent += 1) {
        await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(sent));
        answerLast(session, ws);
        await settle();
      }
      await Promise.all([inFlight, other, trigger, newer]);
      expect(sentPayloads(ws)).toEqual([
        { type: 'OnIdle' },
        { requestedMessage: 'MeterValues' },
        limit(3),
        limit(2),
      ]);
    });

    it('Q2: never replaces a keyed CALL already sent; the newer one queues behind it', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const first = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:1',
      });
      const second = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2), {
        replaceKey: 'lm:1',
      });
      expect(ws.send).toHaveBeenCalledTimes(1);
      answerLast(session, ws);
      await expect(first).resolves.toEqual({ status: 'Accepted' });
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      expect(sentPayloads(ws)).toEqual([limit(1), limit(2)]);
      answerLast(session, ws);
      await expect(second).resolves.toEqual({ status: 'Accepted' });
    });

    it('Q2: different keys (EVSE, purpose, profile id) never replace each other', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const keys = [
        'lm:1:TxDefaultProfile:1000000002',
        'lm:2:TxDefaultProfile:1000000002',
        'lm:1:TxProfile:1000000002',
        'lm:1:TxDefaultProfile:1000000003',
      ];
      const calls = keys.map((replaceKey, i) =>
        correlator.sendCall(ws, session, 'SetChargingProfile', limit(i), { replaceKey }),
      );
      answerLast(session, ws);
      await inFlight;
      for (let i = 0; i < keys.length; i += 1) {
        await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(i + 2));
        answerLast(session, ws);
        await expect(calls[i]).resolves.toEqual({ status: 'Accepted' });
      }
      expect(sentPayloads(ws).slice(1)).toEqual(keys.map((_, i) => limit(i)));
    });

    it('Q3: sends every keyed CALL of a 48 s round at 3 s per answer, none dropped at 30 s', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const outcomes: string[] = [];
      const calls = Array.from({ length: 16 }, (_, i) => {
        const call = correlator.sendCall(ws, session, 'SetChargingProfile', limit(i), {
          replaceKey: `lm:${String(i + 1)}`,
        });
        call.then(
          () => outcomes.push(`ok ${String(i)}`),
          (err: unknown) => outcomes.push(`err ${String(i)} ${(err as Error).name}`),
        );
        return call;
      });
      for (let i = 0; i < 16; i += 1) {
        await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(i + 1));
        await vi.advanceTimersByTimeAsync(3_000);
        answerLast(session, ws);
        await settle();
      }
      await Promise.all(calls);
      expect(ws.send).toHaveBeenCalledTimes(16);
      expect(outcomes.filter((o) => o.startsWith('err'))).toEqual([]);
    });

    it('Q3: an unkeyed CALL queued 30 s still rejects with CommandQueueTimeoutError, as before', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const first = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const unanswered = correlator.sendCall(ws, session, 'GetLocalListVersion', {});
      const unansweredCheck = expect(unanswered).rejects.toBeInstanceOf(CommandTimeoutError);
      const queued = correlator.sendCall(ws, session, 'ClearCache', {});
      const check = expect(queued).rejects.toBeInstanceOf(CommandQueueTimeoutError);
      // A keyed CALL queued at the same time is not dropped by its age.
      const keyed = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:1',
      });
      // The response timeout of the unanswered CALL ends the queued limit too (Q5).
      const keyedCheck = expect(keyed).rejects.toBeInstanceOf(CommandQueueTimeoutError);
      answerLast(session, ws);
      await first;
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(ws.send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await check;
      await unansweredCheck;
      await keyedCheck;
      expect(frames(ws).map((f) => f[2])).toEqual(['Reset', 'GetLocalListVersion']);
    });

    it('Q4: an unkeyed CALL goes ahead of queued keyed ones; each kind stays FIFO', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const k1 = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:1',
      });
      const k2 = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2), {
        replaceKey: 'lm:2',
      });
      const u1 = correlator.sendCall(ws, session, 'RequestStopTransaction', { transactionId: 'a' });
      const u2 = correlator.sendCall(ws, session, 'ClearCache', {});
      const all = [inFlight, u1, u2, k1, k2];
      for (let i = 0; i < all.length; i += 1) {
        await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(i + 1));
        answerLast(session, ws);
        await all[i];
      }
      expect(frames(ws).map((f) => f[2])).toEqual([
        'Reset',
        'RequestStopTransaction',
        'ClearCache',
        'SetChargingProfile',
        'SetChargingProfile',
      ]);
      expect(sentPayloads(ws).slice(3)).toEqual([limit(1), limit(2)]);
    });

    it('Q5: a response timeout rejects every queued keyed CALL; a queued unkeyed CALL keeps its own 30 s', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', { type: 'OnIdle' });
      const inFlightCheck = expect(inFlight).rejects.toBeInstanceOf(CommandTimeoutError);
      const keyed = [1, 2].map((n) =>
        correlator.sendCall(ws, session, 'SetChargingProfile', limit(n), {
          replaceKey: `lm:${String(n)}`,
        }),
      );
      const keyedChecks = keyed.map((k) =>
        expect(k).rejects.toBeInstanceOf(CommandQueueTimeoutError),
      );
      await vi.advanceTimersByTimeAsync(20_000);
      const unkeyed = correlator.sendCall(ws, session, 'ClearCache', {});
      await vi.advanceTimersByTimeAsync(10_000);
      await inFlightCheck;
      await Promise.all(keyedChecks);
      // The unkeyed CALL (queued 10 s) is sent once the timed out CALL releases the lane.
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      expect(frames(ws)[1]?.[2]).toBe('ClearCache');
      answerLast(session, ws);
      await expect(unkeyed).resolves.toEqual({ status: 'Accepted' });
    });

    it('Q6: clearPending rejects queued keyed and unkeyed CALLs; onSend runs only for CALLs sent', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const sent: string[] = [];
      const onSend = (name: string) => (): void => {
        sent.push(name);
      };
      const inFlight = correlator.sendCall(ws, session, 'Reset', {}, { onSend: onSend('reset') });
      const replacedCall = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1), {
        replaceKey: 'lm:1',
        onSend: onSend('replaced'),
      });
      const replacedCheck = expect(replacedCall).rejects.toBeInstanceOf(CommandReplacedError);
      const keyed = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2), {
        replaceKey: 'lm:1',
        onSend: onSend('keyed'),
      });
      const unkeyed = correlator.sendCall(
        ws,
        session,
        'ClearCache',
        {},
        { onSend: onSend('unkeyed') },
      );
      const checks = [inFlight, keyed, unkeyed].map((c) =>
        expect(c).rejects.toThrow('Connection closed'),
      );
      correlator.clearPending(session);
      await Promise.all(checks);
      await replacedCheck;
      expect(sent).toEqual(['reset']);
    });

    it('I9: holds at most one queued CALL per key after many replacements', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const inFlight = correlator.sendCall(ws, session, 'Reset', {});
      const calls = Array.from({ length: 10 }, (_, i) =>
        correlator.sendCall(ws, session, 'SetChargingProfile', limit(i), { replaceKey: 'lm:1' }),
      );
      for (const c of calls.slice(0, -1)) {
        await expect(c).rejects.toBeInstanceOf(CommandReplacedError);
      }
      answerLast(session, ws);
      await inFlight;
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      answerLast(session, ws);
      await expect(calls.at(-1)).resolves.toEqual({ status: 'Accepted' });
      await settle();
      expect(ws.send).toHaveBeenCalledTimes(2);
      expect(sentPayloads(ws)[1]).toEqual(limit(9));
    });

    it('no key at all: FIFO, the 30 s queue drop and the response timeout behave as before', async () => {
      correlator = new MessageCorrelator(logger);
      const ws = mockWs();
      const session = createSessionState('CS-001');
      const a = correlator.sendCall(ws, session, 'SetChargingProfile', limit(1));
      const b = correlator.sendCall(ws, session, 'SetChargingProfile', limit(2));
      const c = correlator.sendCall(ws, session, 'SetChargingProfile', limit(3));
      const bCheck = expect(b).rejects.toBeInstanceOf(CommandTimeoutError);
      const cCheck = expect(c).rejects.toBeInstanceOf(CommandQueueTimeoutError);
      answerLast(session, ws);
      await a;
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      expect(sentPayloads(ws)).toEqual([limit(1), limit(2)]);
      // b goes unanswered: it times out at 30 s from its send; c, queued 30 s, is dropped unsent.
      await vi.advanceTimersByTimeAsync(30_000);
      await bCheck;
      await cCheck;
      expect(ws.send).toHaveBeenCalledTimes(2);
    });
  });
});
