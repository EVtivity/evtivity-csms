// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import pino from 'pino';
import type { PubSubClient, Subscription, DomainEvent } from '@evtivity/lib';
import { StationNotConnectedError } from '../server/command-dispatcher.js';
import { CommandListener } from '../server/command-listener.js';
import {
  clearIssuedCentralTokens,
  isIssuedCentralToken,
} from '../authorization/issued-central-tokens.js';
import {
  CommandQueueTimeoutError,
  CommandReplacedError,
  CommandReplyLostError,
  CommandTimeoutError,
  StationCallError,
} from '../server/message-correlator.js';
import { Ocpp201CommandError } from '../server/ocpp201/to-ocpp201.js';

vi.mock('@evtivity/ocpp-protocol/protocol/message-types', () => ({
  MESSAGE_TYPE_CALL: 2,
  MESSAGE_TYPE_CALLRESULT: 3,
  MESSAGE_TYPE_CALLERROR: 4,
}));

const logger = pino({ level: 'silent' });

describe('CommandListener', () => {
  let dispatcher: {
    sendCommand: Mock;
    sendVersionAwareCommand: Mock;
  };
  let eventBus: {
    publish: Mock<(event: DomainEvent) => Promise<void>>;
    subscribe: Mock;
    drain: Mock<(timeoutMs: number) => Promise<boolean>>;
    track: Mock;
  };
  let pubsub: PubSubClient;
  let subscribeHandler: ((payload: string) => void) | null;
  let mockUnsubscribe: Mock<() => Promise<void>>;
  let mockPublish: Mock<(channel: string, payload: string) => Promise<void>>;

  beforeEach(() => {
    subscribeHandler = null;
    mockUnsubscribe = vi.fn().mockResolvedValue(undefined);
    mockPublish = vi.fn().mockResolvedValue(undefined);

    pubsub = {
      publish: mockPublish,
      subscribe: vi.fn((_channel: string, handler: (payload: string) => void) => {
        subscribeHandler = handler;
        const subscription: Subscription = { unsubscribe: mockUnsubscribe };
        return Promise.resolve(subscription);
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    // Like the real dispatcher, the CALL goes out (onSend) before the response.
    const sendAndAccept = (
      _stationId: string,
      _action: string,
      _payload: Record<string, unknown>,
      options?: { onSend?: (messageId: string) => void },
    ): Promise<Record<string, unknown>> => {
      options?.onSend?.('wire-1');
      return Promise.resolve({ status: 'Accepted' });
    };
    dispatcher = {
      sendCommand: vi.fn(sendAndAccept),
      sendVersionAwareCommand: vi.fn(sendAndAccept),
    };
    eventBus = {
      publish: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn(),
      drain: vi.fn().mockResolvedValue(true),
      track: vi.fn(),
    };
  });

  async function createAndStart() {
    const listener = new CommandListener(pubsub, dispatcher as never, logger, eventBus);
    await listener.start();
    return listener;
  }

  it('starts listening on the ocpp_commands channel', async () => {
    await createAndStart();
    expect(pubsub.subscribe).toHaveBeenCalledWith('ocpp_commands', expect.any(Function));
    expect(subscribeHandler).not.toBeNull();
  });

  it('dispatches version-aware command when version is absent', async () => {
    await createAndStart();
    const payload = JSON.stringify({
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendVersionAwareCommand).toHaveBeenCalledWith(
      'CS-001',
      'Reset',
      { type: 'Soft' },
      { onSend: expect.any(Function) },
    );
  });

  it('remembers the Central idToken of a remote start for Authorize', async () => {
    clearIssuedCentralTokens();
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        stationId: 'CS-001',
        action: 'RequestStartTransaction',
        payload: { evseId: 1, remoteStartId: 7, idToken: { idToken: 'drv-x', type: 'Central' } },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(isIssuedCentralToken('CS-001', 'drv-x')).toBe(true);
    expect(isIssuedCentralToken('CS-002', 'drv-x')).toBe(false);
    clearIssuedCentralTokens();
  });

  it('dispatches direct command when version is present', async () => {
    await createAndStart();
    const payload = JSON.stringify({
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
      version: 'ocpp2.1',
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendCommand).toHaveBeenCalledWith(
      'CS-001',
      'Reset',
      { type: 'Soft' },
      { onSend: expect.any(Function) },
    );
  });

  it('publishes outbound CALL message log', async () => {
    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-1',
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.MessageLog',
        payload: expect.objectContaining({
          direction: 'outbound',
          messageType: 2,
          action: 'Reset',
        }) as unknown,
      }),
    );
  });

  it('publishes a sent marker when a command that asked for it goes out, not before (issue 76)', async () => {
    let send: ((messageId: string) => void) | undefined;
    let answer: ((response: Record<string, unknown>) => void) | undefined;
    dispatcher.sendVersionAwareCommand.mockImplementationOnce(
      (_s: string, _a: string, _p: unknown, options?: { onSend?: (messageId: string) => void }) => {
        send = options?.onSend;
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cut-16',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload: {},
        noQueue: true,
        notifySent: true,
      }),
    );
    await vi.waitFor(() => {
      expect(send).toBeDefined();
    });
    const results = (): string[] =>
      mockPublish.mock.calls
        .filter(([channel]) => channel === 'ocpp_command_results')
        .map(([, p]) => p);
    // Queued behind the station's outstanding CALL: no marker yet.
    expect(results()).toHaveLength(0);
    send?.('wire-q');
    await vi.waitFor(() => {
      expect(results()).toEqual([JSON.stringify({ commandId: 'cut-16', sent: true })]);
    });
    answer?.({ status: 'Accepted' });
    await vi.waitFor(() => {
      expect(results()).toHaveLength(2);
    });
    expect(JSON.parse(results()[1] ?? '{}')).toEqual({
      commandId: 'cut-16',
      response: { status: 'Accepted' },
    });
  });

  it('publishes no sent marker for a command that did not ask for it', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({ commandId: 'cmd-n', stationId: 'CS-001', action: 'Reset', payload: {} }),
    );
    await vi.waitFor(() => {
      expect(mockPublish).toHaveBeenCalledWith('ocpp_command_results', expect.any(String));
    });
    const sentMarkers = mockPublish.mock.calls.filter(([, p]) => p.includes('"sent":true'));
    expect(sentMarkers).toHaveLength(0);
  });

  it('logs the outbound CALL when the dispatcher sends it, not when it is received', async () => {
    let send: ((messageId: string) => void) | undefined;
    let answer: ((response: Record<string, unknown>) => void) | undefined;
    dispatcher.sendVersionAwareCommand.mockImplementationOnce(
      (_s: string, _a: string, _p: unknown, options?: { onSend?: (messageId: string) => void }) => {
        send = options?.onSend;
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({ commandId: 'cmd-q', stationId: 'CS-001', action: 'Reset', payload: {} }),
    );
    await new Promise((r) => setTimeout(r, 10));

    const callLogs = (): unknown[] =>
      eventBus.publish.mock.calls.filter(
        ([e]) =>
          e.eventType === 'ocpp.MessageLog' &&
          (e.payload as { messageType?: number }).messageType === 2,
      );
    // Still waiting behind the station's outstanding CALL: nothing on the wire yet.
    expect(callLogs()).toHaveLength(0);

    send?.('wire-q');
    expect(callLogs()).toHaveLength(1);
    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.MessageLog',
        payload: expect.objectContaining({
          direction: 'outbound',
          messageType: 2,
          messageId: 'wire-q',
          action: 'Reset',
        }) as unknown,
      }),
    );
    answer?.({ status: 'Accepted' });
    await new Promise((r) => setTimeout(r, 10));
  });

  it('logs a missing answer under the message id of the CALL, or of the command never sent', async () => {
    const errorIds = (): unknown[] =>
      eventBus.publish.mock.calls
        .map(([e]) => (e.eventType === 'ocpp.MessageLog' ? e.payload : {}))
        .filter((p) => p['messageType'] === 4)
        .map((p) => p['messageId']);
    await createAndStart();
    const command = { stationId: 'CS-001', action: 'Reset', payload: {} };
    dispatcher.sendVersionAwareCommand.mockImplementationOnce(
      (_s: string, _a: string, _p: unknown, options?: { onSend?: (messageId: string) => void }) => {
        options?.onSend?.('wire-lost');
        return Promise.reject(new CommandTimeoutError('Reset', 'wire-lost'));
      },
    );
    subscribeHandler!(JSON.stringify({ commandId: 'cmd-lost', ...command }));
    await vi.waitFor(() => expect(errorIds()).toEqual(['wire-lost']));

    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new Error('Station not connected'));
    subscribeHandler!(JSON.stringify({ commandId: 'cmd-unsent', ...command }));
    await vi.waitFor(() => expect(errorIds()).toEqual(['wire-lost', 'cmd-unsent']));
  });

  it('leaves the log row of a station reply to the server, which logs it as it arrives', async () => {
    const replies = (): unknown[] =>
      eventBus.publish.mock.calls.filter(
        ([e]) =>
          e.eventType === 'ocpp.MessageLog' &&
          (e.payload as { direction?: string }).direction === 'inbound',
      );
    await createAndStart();
    const command = { stationId: 'CS-001', action: 'Reset', payload: {} };
    subscribeHandler!(JSON.stringify({ commandId: 'cmd-1', ...command }));
    await new Promise((r) => setTimeout(r, 10));
    expect(replies()).toHaveLength(0);

    for (const err of [
      new StationCallError('NotSupported', 'no Reset here'),
      new CommandReplyLostError('Invalid CALLRESULT for Reset', 'invalid_reply'),
    ]) {
      dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(err);
      subscribeHandler!(JSON.stringify({ commandId: `cmd-${err.name}`, ...command }));
      await new Promise((r) => setTimeout(r, 10));
      expect(replies()).toHaveLength(0);
    }
  });

  it('publishes command result via pubsub on success', async () => {
    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-1',
      stationId: 'CS-001',
      action: 'Reset',
      payload: {},
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({ commandId: 'cmd-1', response: { status: 'Accepted' } }),
    );
  });

  it('publishes inbound CALLERROR on failure', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new Error('Station not connected'));

    await createAndStart();
    const payload = JSON.stringify({
      stationId: 'CS-001',
      action: 'Reset',
      payload: {},
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.MessageLog',
        payload: expect.objectContaining({
          direction: 'inbound',
          messageType: 4,
          errorCode: 'InternalError',
        }) as unknown,
      }),
    );
  });

  it('publishes error result via pubsub on failure', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new Error('Station not connected'));

    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-2',
      stationId: 'CS-001',
      action: 'Reset',
      payload: {},
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({ commandId: 'cmd-2', error: 'Station not connected' }),
    );
  });

  it('answers a command refused for an OCPP 2.0.1 station as a version mismatch, not a station error', async () => {
    const refusal = new Ocpp201CommandError(
      'SetDisplayMessage',
      'message.message.format QRCODE is not defined in OCPP 2.0.1',
    );
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(refusal);
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-201',
        stationId: 'CS-201',
        action: 'SetDisplayMessage',
        payload: { message: { id: 1 } },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-201',
        error: refusal.message,
        code: 'OCPP_VERSION_MISMATCH',
      }),
    );
    // Nothing reached the station, so the OCPP log holds no station CALLERROR.
    expect(eventBus.publish).not.toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.MessageLog',
        payload: expect.objectContaining({ messageType: 4 }) as unknown,
      }),
    );
  });

  it('still ends a firmware update refused for an OCPP 2.0.1 station', async () => {
    const refusal = new Ocpp201CommandError('UpdateFirmware', 'the payload does not match');
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(refusal);
    await createAndStart();
    const payload = { requestId: 4, firmware: { location: 'https://fw' } };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-fw201',
        stationId: 'CS-201',
        action: 'UpdateFirmware',
        payload,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.UpdateFirmware',
        payload: { request: payload, error: refusal.message },
      }),
    );
  });

  it('publishes command.ReserveNow with the refusal so the projection cancels the hold', async () => {
    const refusal = new Ocpp201CommandError(
      'ReserveNow',
      'idToken.type DirectPayment is not an OCPP 2.0.1 token type',
    );
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(refusal);
    await createAndStart();
    const payload = {
      id: 7,
      expiryDateTime: '2026-10-17T12:00:00Z',
      idToken: { idToken: 'X', type: 'DirectPayment' },
    };
    // Fire-and-forget, as the worker activation sends it: no commandId.
    subscribeHandler!(JSON.stringify({ stationId: 'CS-201', action: 'ReserveNow', payload }));
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.ReserveNow',
        aggregateId: 'CS-201',
        payload: { request: payload, error: refusal.message, code: 'OCPP_VERSION_MISMATCH' },
      }),
    );
  });

  it('publishes timedOut on the result when the station does not answer', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new CommandTimeoutError('ReserveNow', 'msg-1'),
    );

    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-to',
        stationId: 'CS-001',
        action: 'ReserveNow',
        payload: {},
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-to',
        error: 'Timeout waiting for response to ReserveNow (msg-1)',
        timedOut: true,
      }),
    );
  });

  it('does not mark an error with timeout words as timedOut unless it is a CommandTimeoutError', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new Error('Timeout waiting for response to ReserveNow (msg-2)'),
    );

    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-nt',
        stationId: 'CS-001',
        action: 'ReserveNow',
        payload: {},
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-nt',
        error: 'Timeout waiting for response to ReserveNow (msg-2)',
      }),
    );
  });

  it('handles invalid JSON gracefully', async () => {
    await createAndStart();

    subscribeHandler!('not-valid-json');
    subscribeHandler!('null');
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendCommand).not.toHaveBeenCalled();
    expect(dispatcher.sendVersionAwareCommand).not.toHaveBeenCalled();
  });

  it('stops by unsubscribing', async () => {
    const listener = await createAndStart();

    await listener.stop();

    expect(mockUnsubscribe).toHaveBeenCalled();
  });

  it('publishes command.SetChargingProfile event on SetChargingProfile success', async () => {
    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-10',
      stationId: 'CS-001',
      action: 'SetChargingProfile',
      payload: { evseId: 1, chargingProfile: {} },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.SetChargingProfile',
        aggregateType: 'ChargingStation',
        aggregateId: 'CS-001',
        payload: {
          request: { evseId: 1, chargingProfile: {} },
          response: { status: 'Accepted' },
          commandId: 'cmd-10',
        },
      }),
    );
  });

  it('publishes command.ClearChargingProfile with the request and the answer', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-ccp',
        stationId: 'CS-001',
        action: 'ClearChargingProfile',
        payload: { chargingProfileId: 3 },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.ClearChargingProfile',
        aggregateId: 'CS-001',
        payload: {
          request: { chargingProfileId: 3 },
          response: { status: 'Accepted' },
          commandId: 'cmd-ccp',
        },
      }),
    );
  });

  it('publishes command.ClearChargingProfile with the error when the clear fails', async () => {
    await createAndStart();
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new Error('CALLERROR InternalError: busy'),
    );
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-ccp-err',
        stationId: 'CS-001',
        action: 'ClearChargingProfile',
        payload: { chargingProfileId: 3 },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.ClearChargingProfile',
        aggregateId: 'CS-001',
        payload: {
          request: { chargingProfileId: 3 },
          error: 'CALLERROR InternalError: busy',
          commandId: 'cmd-ccp-err',
        },
      }),
    );
  });

  it('publishes a not queued clear of an offline station as not sent', async () => {
    await createAndStart();
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-ccp-off',
        stationId: 'CS-001',
        action: 'ClearChargingProfile',
        payload: { chargingProfileId: 3 },
        noQueue: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.ClearChargingProfile',
        payload: {
          request: { chargingProfileId: 3 },
          error: 'Station offline, command not queued',
          notSent: true,
          commandId: 'cmd-ccp-off',
        },
      }),
    );
  });

  it('publishes command.GetChargingProfiles with the request and the answer', async () => {
    await createAndStart();
    dispatcher.sendCommand.mockResolvedValueOnce({ status: 'NoProfiles' });
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-gcp',
        stationId: 'CS-001',
        action: 'GetChargingProfiles',
        payload: { requestId: 7, chargingProfile: {} },
        version: 'ocpp2.1',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.GetChargingProfiles',
        aggregateId: 'CS-001',
        payload: {
          request: { requestId: 7, chargingProfile: {} },
          response: { status: 'NoProfiles' },
        },
      }),
    );
  });

  // Finding F11: the text of a station's own CALLERROR never decides.
  it('a CALLERROR that says "is not connected" does not queue the command', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValue(
      new Error('CALLERROR InternalError: EV is not connected'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-ev',
        stationId: 'CS-001',
        action: 'RequestStartTransaction',
        payload: { evseId: 1, remoteStartId: 7 },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    const queued = eventBus.publish.mock.calls.filter(([e]) => e.eventType === 'command.Queued');
    expect(queued).toHaveLength(0);
  });

  it.each([
    ['a queued command refused before the boot', true, 'SecurityError', 1],
    ['a command that did not wait in the queue', false, 'SecurityError', 0],
    ['a queued command refused for another reason', true, 'NotSupported', 0],
  ])('%s: back to the queue or not', async (_case, fromQueue, code, returned) => {
    dispatcher.sendVersionAwareCommand.mockRejectedValue(new StationCallError(code, 'no'));
    await createAndStart();
    const command = { commandId: 'cmd-q', stationId: 'CS-001', action: 'UpdateFirmware' };
    subscribeHandler!(JSON.stringify({ ...command, payload: { requestId: 1 }, fromQueue }));
    await new Promise((r) => setTimeout(r, 10));
    const events = eventBus.publish.mock.calls.map(([e]) => e);
    expect(events.filter((e) => e.eventType === 'command.Queued').map((e) => e.payload)).toEqual(
      returned === 1 ? [{ ...command, payload: { requestId: 1 }, refused: true }] : [],
    );
    // The update is still to come, so it did not fail.
    expect(events.filter((e) => e.eventType === 'command.UpdateFirmware')).toHaveLength(
      1 - returned,
    );
  });

  it('publishes command.Queued event when station is not connected and commandId present', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );

    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-20',
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.Queued',
        aggregateType: 'ChargingStation',
        aggregateId: 'CS-001',
        payload: expect.objectContaining({
          commandId: 'cmd-20',
          stationId: 'CS-001',
          action: 'Reset',
        }) as unknown,
      }),
    );
  });

  it('never queues a station credential change for an offline station', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-pw',
        stationId: 'CS-001',
        action: 'SetVariables',
        payload: {
          setVariableData: [
            {
              component: { name: 'SecurityCtrlr' },
              variable: { name: 'BasicAuthPassword' },
              attributeValue: 'SeedStationPass1234',
            },
          ],
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    const types = eventBus.publish.mock.calls.map((c) => c[0].eventType);
    expect(types).not.toContain('command.Queued');
    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-pw',
        error: 'Station offline, a station credential change is not queued',
        // Callers tell an unsent command from a failed one by this flag.
        offline: true,
      }),
    );
    // The outbound CALL row is logged masked.
    expect(JSON.stringify(eventBus.publish.mock.calls)).not.toContain('SeedStationPass1234');
  });

  it.each([
    ['connection_closed', 'Connection closed'],
    ['invalid_reply', 'Invalid CALLRESULT for SetVariables'],
  ] as const)('answers replyLost when a sent command lost its reply (%s)', async (why, text) => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new CommandReplyLostError(text, why));
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-lost',
        stationId: 'CS-001',
        action: 'SetVariables',
        payload: { setVariableData: [] },
      }),
    );
    await vi.waitFor(() => {
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpp_command_results',
        JSON.stringify({ commandId: 'cmd-lost', error: text, replyLost: true }),
      );
    });
  });

  it('never queues a noQueue command for an offline station and answers an error', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-ocpi',
        stationId: 'CS-001',
        action: 'RequestStartTransaction',
        payload: { idToken: { idToken: 'TOK', type: 'ISO14443' }, remoteStartId: 9 },
        noQueue: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    // No command.Queued event: nothing reaches offline_command_queue.
    const types = eventBus.publish.mock.calls.map((c) => c[0].eventType);
    expect(types).not.toContain('command.Queued');
    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-ocpi',
        error: 'Station offline, command not queued',
        offline: true,
      }),
    );
  });

  describe('SetVariableMonitoring', () => {
    const signalItem = {
      component: { name: 'DataLink', instance: 'Modem1' },
      variable: { name: 'SignalStrength' },
      type: 'LowerThreshold',
      value: -100,
      severity: 6,
    };
    const powerItem = {
      component: { name: 'EVSE' },
      variable: { name: 'Power' },
      type: 'UpperThreshold',
      value: 22000,
      severity: 5,
    };
    const send = (items: unknown[], extra: Record<string, unknown> = {}): void => {
      subscribeHandler!(
        JSON.stringify({
          commandId: 'cmd-mon',
          stationId: 'CS-001',
          action: 'SetVariableMonitoring',
          payload: { setMonitoringData: items },
          ...extra,
        }),
      );
    };
    const monitorEvents = (): Array<Record<string, unknown>> =>
      eventBus.publish.mock.calls
        .map((c) => c[0] as { eventType: string; payload: Record<string, unknown> })
        .filter((e) => e.eventType === 'command.SetVariableMonitoring')
        .map((e) => e.payload);

    it('publishes the answer only for a request with a DataLink.SignalStrength item', async () => {
      await createAndStart();
      dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ setMonitoringResult: [] });
      send([powerItem]);
      await new Promise((r) => setTimeout(r, 10));
      expect(monitorEvents()).toEqual([]);

      dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ setMonitoringResult: [] });
      send([signalItem]);
      await new Promise((r) => setTimeout(r, 10));
      expect(monitorEvents()).toEqual([
        { request: { setMonitoringData: [signalItem] }, response: { setMonitoringResult: [] } },
      ]);
    });

    it('publishes the failure of a low signal monitor: no answer, or a station not connected', async () => {
      await createAndStart();
      dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
        new CommandTimeoutError('SetVariableMonitoring', 'msg-1'),
      );
      send([signalItem]);
      await new Promise((r) => setTimeout(r, 10));
      dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
        new StationNotConnectedError('CS-001'),
      );
      send([signalItem], { noQueue: true });
      await new Promise((r) => setTimeout(r, 10));
      dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new Error('CALLERROR boom'));
      send([powerItem]);
      await new Promise((r) => setTimeout(r, 10));

      const events = monitorEvents();
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        request: { setMonitoringData: [signalItem] },
        timedOut: true,
      });
      expect(typeof events[0]?.['error']).toBe('string');
      expect(events[1]).toEqual({
        request: { setMonitoringData: [signalItem] },
        error: 'Station offline, command not queued',
      });
    });

    it('publishes the answer or failure of a GetMonitoringReport that reads a low signal monitor', async () => {
      await createAndStart();
      const read = {
        requestId: 7,
        monitoringCriteria: ['ThresholdMonitoring'],
        componentVariable: [
          {
            component: { name: 'DataLink', instance: 'Modem1' },
            variable: { name: 'SignalStrength' },
          },
        ],
      };
      const report = (payload: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
        subscribeHandler!(
          JSON.stringify({ stationId: 'CS-001', action: 'GetMonitoringReport', payload, ...extra }),
        );
      };
      const reportEvents = (): Array<Record<string, unknown>> =>
        eventBus.publish.mock.calls
          .map((c) => c[0] as { eventType: string; payload: Record<string, unknown> })
          .filter((e) => e.eventType === 'command.GetMonitoringReport')
          .map((e) => e.payload);

      dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ status: 'Accepted' });
      report({ requestId: 8, monitoringCriteria: ['DeltaMonitoring'] });
      await new Promise((r) => setTimeout(r, 10));
      expect(reportEvents()).toEqual([]);

      dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ status: 'EmptyResultSet' });
      report(read);
      await new Promise((r) => setTimeout(r, 10));
      dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
        new CommandTimeoutError('GetMonitoringReport', 'msg-2'),
      );
      report(read, { noQueue: true });
      await new Promise((r) => setTimeout(r, 10));
      expect(reportEvents()).toEqual([
        { request: read, response: { status: 'EmptyResultSet' } },
        expect.objectContaining({ request: read, timedOut: true }),
      ]);
    });
  });

  it('sends queued result via pubsub when station offline', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );

    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-21',
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-21',
        error: 'Station offline, command queued',
        queued: true,
      }),
    );

    // Should NOT publish a CALLERROR message log
    const callErrorCalls = eventBus.publish.mock.calls.filter(
      (call: unknown[]) =>
        (call[0] as { payload?: { messageType?: number } }).payload?.messageType === 4,
    );
    expect(callErrorCalls).toHaveLength(0);
  });

  it('skips dispatch when registry shows another instance owns the station', async () => {
    const mockRegistry = {
      register: vi.fn(),
      unregister: vi.fn(),
      getInstanceId: vi.fn().mockResolvedValue('instance-2'),
    };

    const listener = new CommandListener(pubsub, dispatcher as never, logger, eventBus, {
      registry: mockRegistry,
      instanceId: 'instance-1',
    });
    await listener.start();

    const payload = JSON.stringify({
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendCommand).not.toHaveBeenCalled();
    expect(dispatcher.sendVersionAwareCommand).not.toHaveBeenCalled();
  });

  it('proceeds with dispatch when registry shows same instance owns station', async () => {
    const mockRegistry = {
      register: vi.fn(),
      unregister: vi.fn(),
      getInstanceId: vi.fn().mockResolvedValue('instance-1'),
    };

    const listener = new CommandListener(pubsub, dispatcher as never, logger, eventBus, {
      registry: mockRegistry,
      instanceId: 'instance-1',
    });
    await listener.start();

    const payload = JSON.stringify({
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendVersionAwareCommand).toHaveBeenCalledWith(
      'CS-001',
      'Reset',
      { type: 'Soft' },
      { onSend: expect.any(Function) },
    );
  });

  // ---- No retries ----

  it('sends a timed-out command once and reports timedOut', async () => {
    dispatcher.sendCommand
      .mockRejectedValueOnce(new CommandTimeoutError('Reset', 'm1'))
      .mockResolvedValueOnce({ status: 'Accepted' });

    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-timeout',
      stationId: 'CS-001',
      action: 'Reset',
      payload: { type: 'Soft' },
      version: 'ocpp2.1',
    });

    subscribeHandler!(payload);
    // Longer than the old 1 s first retry delay.
    await new Promise((r) => setTimeout(r, 1500));

    expect(dispatcher.sendCommand).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({
        commandId: 'cmd-timeout',
        error: 'Timeout waiting for response to Reset (m1)',
        timedOut: true,
      }),
    );
  });

  it('does not retry on non-timeout errors', async () => {
    dispatcher.sendCommand.mockRejectedValueOnce(new Error('Station rejected: NotImplemented'));

    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-nontimeout',
      stationId: 'CS-001',
      action: 'GetLog',
      payload: {},
      version: 'ocpp2.1',
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 100));

    // shouldRetry returns false for non-timeout errors
    expect(dispatcher.sendCommand).toHaveBeenCalledTimes(1);
  });

  it('publishes command.GetDiagnostics event on success', async () => {
    await createAndStart();
    const payload = JSON.stringify({
      commandId: 'cmd-diag',
      stationId: 'CS-001',
      action: 'GetDiagnostics',
      payload: { location: 'ftp://example.com' },
      version: 'ocpp1.6',
    });

    subscribeHandler!(payload);
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.GetDiagnostics',
        aggregateType: 'ChargingStation',
        aggregateId: 'CS-001',
      }),
    );
  });

  it('sends the real file transfer URL and publishes only the masked one', async () => {
    const url = 'ftp://fw:UrlSecret99@files.example.com:21/fw.bin';
    const masked = 'ftp://fw:[redacted]@files.example.com:21/fw.bin';
    await createAndStart();
    for (const [action, request] of [
      ['UpdateFirmware', { requestId: 1, firmware: { location: url, retrieveDateTime: 'x' } }],
      ['GetLog', { logType: 'DiagnosticsLog', requestId: 2, log: { remoteLocation: url } }],
      ['GetDiagnostics', { location: url }],
    ] as const) {
      subscribeHandler!(
        JSON.stringify({ commandId: `c-${action}`, stationId: 'CS-001', action, payload: request }),
      );
    }
    await new Promise((r) => setTimeout(r, 10));

    // The station gets the real URL.
    const sent = JSON.stringify(dispatcher.sendVersionAwareCommand.mock.calls);
    expect(sent).toContain(url);
    // Every published event (message log and command events) holds the masked one.
    const published = JSON.stringify(eventBus.publish.mock.calls);
    expect(published).not.toContain('UrlSecret99');
    for (const type of ['command.UpdateFirmware', 'command.GetLog', 'command.GetDiagnostics']) {
      const event = eventBus.publish.mock.calls.find(([e]) => e.eventType === type)?.[0];
      expect(JSON.stringify(event?.payload), type).toContain(masked);
    }
  });

  it('queues an offline UpdateFirmware with the real URL (the station needs it)', async () => {
    const url = 'ftp://fw:UrlSecret99@files.example.com/fw.bin';
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-q',
        stationId: 'CS-001',
        action: 'UpdateFirmware',
        payload: { requestId: 3, firmware: { location: url, retrieveDateTime: 'x' } },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    const queued = eventBus.publish.mock.calls.find(([e]) => e.eventType === 'command.Queued');
    expect(JSON.stringify(queued?.[0].payload)).toContain(url);
  });

  it('rethrows and logs when subscribing fails', async () => {
    const failingPubsub: PubSubClient = {
      publish: mockPublish,
      subscribe: vi.fn().mockRejectedValue(new Error('Redis unavailable')),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const listener = new CommandListener(failingPubsub, dispatcher as never, logger, eventBus);

    await expect(listener.start()).rejects.toThrow('Redis unavailable');
  });

  it('rethrows when subscribing fails with a non-Error value', async () => {
    const failingPubsub: PubSubClient = {
      publish: mockPublish,
      subscribe: vi.fn().mockRejectedValue('redis string failure'),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const listener = new CommandListener(failingPubsub, dispatcher as never, logger, eventBus);

    await expect(listener.start()).rejects.toBe('redis string failure');
  });

  it('stringifies a non-Error dispatch failure into the error result', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce('plain string failure');
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-strerr',
        stationId: 'CS-001',
        action: 'TriggerMessage',
        payload: {},
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({ commandId: 'cmd-strerr', error: 'plain string failure' }),
    );
  });

  it('drops a payload missing required fields without dispatching', async () => {
    await createAndStart();
    // Missing action and payload.
    subscribeHandler!(JSON.stringify({ stationId: 'CS-001' }));
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendCommand).not.toHaveBeenCalled();
    expect(dispatcher.sendVersionAwareCommand).not.toHaveBeenCalled();
  });

  it('drops a payload whose commandId is not a string', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({ commandId: 123, stationId: 'CS-001', action: 'Reset', payload: {} }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendCommand).not.toHaveBeenCalled();
    expect(dispatcher.sendVersionAwareCommand).not.toHaveBeenCalled();
  });

  it('proceeds with dispatch (fail-open) when the registry lookup throws', async () => {
    const mockRegistry = {
      register: vi.fn(),
      unregister: vi.fn(),
      getInstanceId: vi.fn().mockRejectedValue(new Error('registry down')),
    };

    const listener = new CommandListener(pubsub, dispatcher as never, logger, eventBus, {
      registry: mockRegistry,
      instanceId: 'instance-1',
    });
    await listener.start();

    subscribeHandler!(
      JSON.stringify({ stationId: 'CS-001', action: 'Reset', payload: { type: 'Soft' } }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatcher.sendVersionAwareCommand).toHaveBeenCalledWith(
      'CS-001',
      'Reset',
      { type: 'Soft' },
      { onSend: expect.any(Function) },
    );
  });

  it('publishes pnc.InstallCertificateResult on InstallCertificate success', async () => {
    dispatcher.sendCommand.mockResolvedValueOnce({ status: 'Accepted' });
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cert',
        stationId: 'CS-001',
        action: 'InstallCertificate',
        payload: { certificateType: 'V2GRootCertificate', certificate: 'PEM' },
        version: 'ocpp2.1',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'pnc.InstallCertificateResult',
        aggregateType: 'ChargingStation',
        aggregateId: 'CS-001',
        payload: expect.objectContaining({
          certificateType: 'V2GRootCertificate',
          status: 'Accepted',
        }) as unknown,
      }),
    );
  });

  it('publishes pnc.CertificateSignedResult with the chain, type and station answer', async () => {
    dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ status: 'Accepted' });
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-signed',
        stationId: 'CS-001',
        action: 'CertificateSigned',
        payload: { certificateChain: 'PEM', certificateType: 'V2GCertificate', requestId: 3 },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'pnc.CertificateSignedResult',
        aggregateId: 'CS-001',
        payload: {
          certificateChain: 'PEM',
          certificateType: 'V2GCertificate',
          status: 'Accepted',
        },
      }),
    );
  });

  it('types a 1.6 CertificateSigned result as the station certificate', async () => {
    dispatcher.sendCommand.mockResolvedValueOnce({ status: 'Rejected' });
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-signed-16',
        stationId: 'CS-001',
        action: 'CertificateSigned',
        payload: { certificateChain: 'PEM' },
        version: 'ocpp1.6',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'pnc.CertificateSignedResult',
        payload: expect.objectContaining({
          certificateType: 'ChargingStationCertificate',
          status: 'Rejected',
        }) as unknown,
      }),
    );
  });

  it('publishes command.GetVariables on GetVariables success', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-gv',
        stationId: 'CS-001',
        action: 'GetVariables',
        payload: { getVariableData: [] },
        version: 'ocpp2.1',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'command.GetVariables', aggregateId: 'CS-001' }),
    );
  });

  it('publishes command.GetConfiguration on GetConfiguration success', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-gc',
        stationId: 'CS-001',
        action: 'GetConfiguration',
        payload: { key: ['HeartbeatInterval'] },
        version: 'ocpp1.6',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'command.GetConfiguration', aggregateId: 'CS-001' }),
    );
  });

  it('publishes command.UpdateFirmware on UpdateFirmware success', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-fw',
        stationId: 'CS-001',
        action: 'UpdateFirmware',
        payload: { location: 'https://fw', retrieveDate: '2026-01-01T00:00:00Z' },
        version: 'ocpp2.1',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'command.UpdateFirmware', aggregateId: 'CS-001' }),
    );
  });

  it('publishes command.PublishFirmware with the controller answer', async () => {
    dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ status: 'Rejected' });
    await createAndStart();
    const payload = { location: 'https://fw', checksum: 'a'.repeat(32), requestId: 3 };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-pub',
        stationId: 'LC-1',
        action: 'PublishFirmware',
        payload,
      }),
    );
    await vi.waitFor(() => {
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'command.PublishFirmware',
          aggregateId: 'LC-1',
          payload: { request: payload, response: { status: 'Rejected' } },
        }),
      );
    });
  });

  it('publishes command.PublishFirmware for a CALLERROR, never for a timeout', async () => {
    dispatcher.sendVersionAwareCommand
      .mockRejectedValueOnce(new Error('CALLERROR NotSupported: no'))
      .mockRejectedValueOnce(new CommandTimeoutError('PublishFirmware', 'msg-p2'));
    await createAndStart();
    const payload = { location: 'https://fw', checksum: 'a'.repeat(32), requestId: 4 };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-p1',
        stationId: 'LC-1',
        action: 'PublishFirmware',
        payload,
      }),
    );
    await vi.waitFor(() => {
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'command.PublishFirmware',
          aggregateId: 'LC-1',
          payload: { request: payload, error: 'CALLERROR NotSupported: no' },
        }),
      );
    });
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-p2',
        stationId: 'LC-2',
        action: 'PublishFirmware',
        payload,
      }),
    );
    await vi.waitFor(() => {
      expect(dispatcher.sendVersionAwareCommand).toHaveBeenCalledTimes(2);
    });
    expect(eventBus.publish).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'command.PublishFirmware', aggregateId: 'LC-2' }),
    );
  });

  it('publishes command.UpdateFirmware on 1.6 SignedUpdateFirmware success', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-sfw',
        stationId: 'CS-001',
        action: 'SignedUpdateFirmware',
        payload: {
          requestId: 5,
          firmware: { location: 'https://fw', retrieveDateTime: '2026-01-01T00:00:00Z' },
        },
        version: 'ocpp1.6',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'command.UpdateFirmware', aggregateId: 'CS-001' }),
    );
  });

  it('publishes command.UpdateFirmware with the error when the station answers with an error', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new Error('NotSupported'));
    await createAndStart();
    const payload = { requestId: 9, firmware: { location: 'https://fw' } };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-fw-err',
        stationId: 'CS-001',
        action: 'UpdateFirmware',
        payload,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.UpdateFirmware',
        payload: { request: payload, error: 'NotSupported' },
      }),
    );
  });

  it('publishes command.SetChargingProfile with the error when the station answers CALLERROR', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new Error('CALLERROR NotSupported: no smart charging'),
    );
    await createAndStart();
    const payload = { evseId: 0, chargingProfile: { id: 1000000000, stackLevel: 1 } };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cp-err',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.SetChargingProfile',
        payload: {
          request: payload,
          error: 'CALLERROR NotSupported: no smart charging',
          commandId: 'cmd-cp-err',
        },
      }),
    );
  });

  it('reports a charging profile that could not be sent as not sent, not refused', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cp-send',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload: { evseId: 0, chargingProfile: { id: 1000000000 } },
        noQueue: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    // Published as not sent: load management reads it as no answer, not a refusal.
    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.SetChargingProfile',
        payload: expect.objectContaining({ notSent: true, commandId: 'cmd-cp-send' }),
      }),
    );
  });

  it('reports a charging profile the station did not answer as not sent', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new CommandTimeoutError('SetChargingProfile', 'm-cp'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cp-timeout',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload: { evseId: 1, chargingProfile: { id: 7, chargingProfilePurpose: 'TxProfile' } },
        noQueue: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.SetChargingProfile',
        payload: expect.objectContaining({
          notSent: true,
          timedOut: true,
          commandId: 'cmd-cp-timeout',
        }),
      }),
    );
  });

  it('reports a charging profile that gave up behind an unanswered call as timed out', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new CommandQueueTimeoutError('SetChargingProfile'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cp-queued',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload: { evseId: 1, chargingProfile: { id: 1000000002 } },
        noQueue: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.SetChargingProfile',
        payload: expect.objectContaining({ notSent: true, timedOut: true }),
      }),
    );
  });

  // Issue 76 queue fix (Q1, L1): the replace key reaches the dispatcher, and a
  // CALL a newer limit replaced comes back as replaced, never as a failure or timeout.
  it('passes the replace key to the dispatcher and reports a replaced limit as replaced', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new CommandReplacedError('SetChargingProfile', 'lm:1:TxDefaultProfile:1000000002'),
    );
    await createAndStart();
    const payload = { evseId: 1, chargingProfile: { id: 1000000002 } };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cp-replaced',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload,
        noQueue: true,
        replaceKey: 'lm:1:TxDefaultProfile:1000000002',
      }),
    );
    await vi.waitFor(() => {
      expect(
        mockPublish.mock.calls.filter(([channel]) => channel === 'ocpp_command_results'),
      ).toHaveLength(1);
    });
    expect(dispatcher.sendVersionAwareCommand).toHaveBeenCalledWith(
      'CS-001',
      'SetChargingProfile',
      payload,
      expect.objectContaining({ replaceKey: 'lm:1:TxDefaultProfile:1000000002' }),
    );
    const result = JSON.parse(
      mockPublish.mock.calls.find(([channel]) => channel === 'ocpp_command_results')?.[1] ?? '{}',
    ) as Record<string, unknown>;
    expect(result).toMatchObject({ commandId: 'cmd-cp-replaced', replaced: true });
    expect(result).not.toHaveProperty('timedOut');
    const event = vi
      .mocked(eventBus.publish)
      .mock.calls.map(([e]) => e as { eventType: string; payload: Record<string, unknown> })
      .find((e) => e.eventType === 'command.SetChargingProfile');
    expect(event?.payload).toMatchObject({ replaced: true, commandId: 'cmd-cp-replaced' });
    expect(event?.payload).not.toHaveProperty('notSent');
    expect(event?.payload).not.toHaveProperty('timedOut');
  });

  it('sends no replace key to the dispatcher for a command without one', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({ commandId: 'cmd-reset', stationId: 'CS-001', action: 'Reset', payload: {} }),
    );
    await vi.waitFor(() => {
      expect(dispatcher.sendVersionAwareCommand).toHaveBeenCalled();
    });
    const options = dispatcher.sendVersionAwareCommand.mock.calls[0]?.[3] as Record<
      string,
      unknown
    >;
    expect(options).not.toHaveProperty('replaceKey');
  });

  it('publishes an offline SetChargingProfile as not sent with its command id', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new StationNotConnectedError('CS-001'),
    );
    await createAndStart();
    const payload = { evseId: 0, chargingProfile: { id: 1000000000 } };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-cp-offline',
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload,
        noQueue: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    const events = eventBus.publish.mock.calls
      .map((c) => c[0] as { eventType: string; payload: Record<string, unknown> })
      .filter((e) => e.eventType === 'command.SetChargingProfile');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ notSent: true, commandId: 'cmd-cp-offline' });
    // Not connected: the station never saw it, no backoff.
    expect(events[0]?.payload).not.toHaveProperty('timedOut');
  });

  it('publishes a SetChargingProfile without a command id without the field', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        stationId: 'CS-001',
        action: 'SetChargingProfile',
        payload: { evseId: 1, chargingProfile: {} },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    const event = eventBus.publish.mock.calls
      .map((c) => c[0] as { eventType: string; payload: Record<string, unknown> })
      .find((e) => e.eventType === 'command.SetChargingProfile');
    expect(event?.payload).not.toHaveProperty('commandId');
  });

  it('reports a firmware update whose command timed out as timed out, not as failed', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new CommandTimeoutError('UpdateFirmware', 'm2'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-fw-to',
        stationId: 'CS-001',
        action: 'UpdateFirmware',
        payload: { requestId: 10, firmware: { location: 'https://fw' } },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    // The station may still have accepted: no error, so the projection only records the time.
    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.UpdateFirmware',
        payload: {
          request: { requestId: 10, firmware: { location: 'https://fw' } },
          timedOut: true,
        },
      }),
    );
  });

  it.each([
    ['UpdateFirmware', new CommandReplyLostError('Connection closed', 'connection_closed')],
    ['SignedUpdateFirmware', new CommandReplyLostError('Connection closed', 'connection_closed')],
    [
      'UpdateFirmware',
      new CommandReplyLostError(
        'Invalid CALLRESULT for UpdateFirmware: response payload failed schema validation',
        'invalid_reply',
      ),
    ],
  ])(
    'reports a sent %s whose reply was lost (%s) as timed out, not as failed',
    async (action, err) => {
      dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(err);
      await createAndStart();
      const payload = { requestId: 11, firmware: { location: 'https://fw' } };
      subscribeHandler!(
        JSON.stringify({ commandId: 'cmd-fw-lost', stationId: 'CS-001', action, payload }),
      );
      await new Promise((r) => setTimeout(r, 10));

      // The station may have received it: the update stays open for its reports.
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'command.UpdateFirmware',
          payload: { request: payload, timedOut: true },
        }),
      );
    },
  );

  it('ends an UpdateFirmware dropped from the queue on close (never sent) as failed', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(new Error('Connection closed'));
    await createAndStart();
    const payload = { requestId: 12, firmware: { location: 'https://fw' } };
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-fw-q',
        stationId: 'CS-001',
        action: 'UpdateFirmware',
        payload,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.UpdateFirmware',
        payload: { request: payload, error: 'Connection closed' },
      }),
    );
  });

  it('publishes command.GetLog on GetLog success', async () => {
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-log',
        stationId: 'CS-001',
        action: 'GetLog',
        payload: { logType: 'DiagnosticsLog' },
        version: 'ocpp2.1',
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'command.GetLog', aggregateId: 'CS-001' }),
    );
  });

  it('publishes command.ReserveNow on ReserveNow success so projections can roll back', async () => {
    dispatcher.sendVersionAwareCommand.mockResolvedValueOnce({ status: 'Occupied' });
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-resv',
        stationId: 'CS-001',
        action: 'ReserveNow',
        payload: { id: 7, evseId: 1 },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'command.ReserveNow',
        aggregateId: 'CS-001',
        payload: {
          request: { id: 7, evseId: 1 },
          response: { status: 'Occupied' },
        },
      }),
    );
  });

  it.each([
    ['ClearDisplayMessage', { id: 3 }, { status: 'Accepted' }],
    ['SetDisplayMessage', { message: { id: 3 } }, { status: 'Rejected' }],
  ])(
    'publishes command.%s with the station reply so the projection records it',
    async (action, payload, response) => {
      dispatcher.sendVersionAwareCommand.mockResolvedValueOnce(response);
      await createAndStart();
      subscribeHandler!(
        JSON.stringify({ commandId: 'cmd-dm', stationId: 'CS-001', action, payload }),
      );
      await new Promise((r) => setTimeout(r, 10));

      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: `command.${action}`,
          aggregateId: 'CS-001',
          payload: { request: payload, response },
        }),
      );
    },
  );

  it('publishes CALLERROR and error result for a non-offline failure with commandId', async () => {
    dispatcher.sendVersionAwareCommand.mockRejectedValueOnce(
      new Error('Station rejected: NotImplemented'),
    );
    await createAndStart();
    subscribeHandler!(
      JSON.stringify({
        commandId: 'cmd-err',
        stationId: 'CS-001',
        action: 'TriggerMessage',
        payload: {},
      }),
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.MessageLog',
        payload: expect.objectContaining({
          direction: 'inbound',
          messageType: 4,
          errorDescription: 'Station rejected: NotImplemented',
        }) as unknown,
      }),
    );
    expect(mockPublish).toHaveBeenCalledWith(
      'ocpp_command_results',
      JSON.stringify({ commandId: 'cmd-err', error: 'Station rejected: NotImplemented' }),
    );
  });
});
