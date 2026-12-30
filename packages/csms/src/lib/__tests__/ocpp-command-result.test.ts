// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import en from '@/i18n/locales/en.json';
import { commandResultJson, commandResultLines } from '../ocpp-command-result';

const i18n = createInstance({
  lng: 'en',
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});
await i18n.init();
const { t } = i18n;

function lines(response: Record<string, unknown> | undefined, status = 'accepted') {
  return commandResultLines(response != null ? { status, response } : { status }, t);
}

describe('commandResultLines', () => {
  it('says accepted only when the station accepted', () => {
    expect(lines({ status: 'Accepted' })).toEqual([
      { tone: 'success', text: 'The station accepted the command.' },
    ]);
    // The API replies `accepted` as soon as the station answers, whatever it answers.
    for (const status of ['Rejected', 'UnknownConnector', 'UnlockFailed', 'NotSupported', 'X']) {
      const [line] = lines({ status });
      expect(line?.tone).toBe('destructive');
      expect(line?.text).not.toContain('accepted the command');
    }
  });

  it('names what the station answered', () => {
    expect(lines({ status: 'UnknownConnector' })[0]?.text).toBe(
      'The station does not have this connector.',
    );
    expect(lines({ status: 'VersionMismatch' })[0]?.text).toBe(
      'The station refused the command and answered: Version Mismatch.',
    );
    expect(lines({ status: 'Scheduled' })[0]?.tone).toBe('warning');
    expect(lines({ status: 'NoProfiles' })[0]?.tone).toBe('info');
    expect(lines({})[0]?.text).toBe('The station confirmed the command.');
  });

  it('reads the answer of each monitor', () => {
    expect(lines({ setMonitoringResult: [{ status: 'Rejected' }] })).toEqual([
      { tone: 'destructive', text: 'The station rejected the command.' },
    ]);
    const accepted = { status: 'Accepted' };
    expect(lines({ setMonitoringResult: [accepted, accepted] })).toEqual([
      { tone: 'success', text: 'The station accepted the command.' },
    ]);
    // Some of them: never the plain line of an accepted command.
    expect(lines({ setMonitoringResult: [accepted, { status: 'Rejected' }, accepted] })).toEqual([
      { tone: 'warning', text: 'The station accepted 2 of 3 entries.' },
      { tone: 'destructive', text: 'The station rejected the command.' },
    ]);
    expect(
      lines({ clearMonitoringResult: [accepted, { status: 'NotFound' }] }).map((line) => line.tone),
    ).toEqual(['warning', 'info']);
  });

  it('says that an OCPP 1.6 station does not know the configuration key', () => {
    const answer = { status: 'accepted', response: { status: 'NotSupported' } };
    expect(commandResultLines({ ...answer, action: 'ChangeConfiguration' }, t)[0]?.text).toBe(
      'The station does not know this configuration key.',
    );
    expect(commandResultLines({ ...answer, action: 'ReserveNow' }, t)[0]?.text).toBe(
      'The station does not support this command.',
    );
  });

  it('adds the reason the station gave', () => {
    expect(
      lines({ status: 'Rejected', statusInfo: { reasonCode: 'InvalidIdToken' } })[1]?.text,
    ).toBe('Reason the station gave: InvalidIdToken');
  });

  it('names why EVtivity refused a start in words, not as an answer of the station', () => {
    const response = {
      status: 'Rejected',
      statusInfo: { reasonCode: 'x', additionalInfo: 'Authorization rejected: NoCredit' },
    };
    const refused = { status: 'accepted', response, refusedReason: 'account_credit_limit' };
    expect(commandResultLines(refused, t)).toEqual([
      { tone: 'destructive', text: 'EVtivity refused the start: Fleet Credit Limit Reached.' },
    ]);
    // The reason can name the other session behind it.
    const other = { ...refused, refusedReason: 'concurrent_session ses_1' };
    expect(commandResultLines(other, t)[0]?.text).toContain('Already Charging in Another Session');
  });

  it('says that an accepted start still waits for the cable and the authorization', () => {
    const start = { idToken: 'CARD', requestedAt: '2026-12-25T10:00:00.000Z' };
    expect(
      commandResultLines({ status: 'accepted', response: { status: 'Accepted' }, start }, t),
    ).toEqual([
      {
        tone: 'success',
        text: 'The station accepted the command. Charging starts when the cable is plugged in and the start is authorized.',
      },
    ]);
  });

  it('reads the result of each variable', () => {
    const variable = { component: { name: 'TxCtrlr' }, variable: { name: 'EVConnectionTimeOut' } };
    expect(
      lines({
        getVariableResult: [{ ...variable, attributeStatus: 'Accepted', attributeValue: '60' }],
      }),
    ).toEqual([{ tone: 'success', text: 'The station reports TxCtrlr.EVConnectionTimeOut = 60' }]);
    expect(
      lines({ setVariableResult: [{ ...variable, attributeStatus: 'UnknownVariable' }] })[0]?.tone,
    ).toBe('destructive');
    const many = Array.from({ length: 8 }, (_, i) => ({
      ...variable,
      attributeStatus: i === 0 ? 'Rejected' : 'Accepted',
    }));
    expect(lines({ setVariableResult: many })).toEqual([
      { tone: 'warning', text: 'The station accepted 7 of 8 variables.' },
    ]);
  });

  it('reads an OCPP 1.6 configuration answer', () => {
    expect(
      lines({ configurationKey: [{ key: 'HeartbeatInterval', value: '60' }], unknownKey: ['Foo'] }),
    ).toEqual([
      { tone: 'success', text: 'The station reports HeartbeatInterval = 60' },
      { tone: 'destructive', text: 'The station does not know Foo.' },
    ]);
  });

  it('counts the settings of an OCPP 1.6 configuration answer', () => {
    const configurationKey = [{ key: 'A' }, { key: 'B' }];
    expect(lines({ configurationKey })).toEqual([
      { tone: 'success', text: 'The station sent 2 settings.' },
    ]);
  });

  it.each([
    [{ listVersion: 3 }, 'success', 'The local list on the station has version 3.'],
    [{ versionNumber: 3 }, 'success', 'The local list on the station has version 3.'],
    [{ versionNumber: 0 }, 'info', 'The station has no local list.'],
    [{ listVersion: -1 }, 'info', 'The station has no local list.'],
  ])('says the local list version of %j', (response, tone, text) => {
    expect(
      commandResultLines({ status: 'accepted', action: 'GetLocalListVersion', response }, t),
    ).toEqual([{ tone, text }]);
  });

  it('does not call an OCPP 1.6 connector it cannot unlock an unknown command', () => {
    const response = { status: 'NotSupported' };
    expect(
      commandResultLines({ status: 'accepted', action: 'UnlockConnector', response }, t)[0]?.text,
    ).toBe('The station does not have this connector or cannot unlock it.');
    expect(
      commandResultLines({ status: 'accepted', action: 'TriggerMessage', response }, t)[0]?.text,
    ).toBe('The station does not support this command.');
  });

  it('tells a queued, unanswered and failed command apart', () => {
    expect(lines(undefined, 'queued')[0]?.tone).toBe('warning');
    expect(lines(undefined, 'timeout')[0]?.text).toBe('The station did not answer in time.');
    expect(commandResultLines({ status: 'error', error: 'Socket closed' }, t)[0]?.text).toBe(
      'Socket closed',
    );
  });

  it('says what an OCPP error means, with the reason of the station on its own line', () => {
    const answered = (error: string) => commandResultLines({ status: 'error', error }, t);
    expect(answered('CALLERROR InternalError: disk full')).toEqual([
      { tone: 'destructive', text: 'The station could not carry out the command.' },
      { tone: 'info', text: 'Reason the station gave: disk full' },
    ]);
    expect(answered('CALLERROR NotImplemented: ')).toEqual([
      { tone: 'destructive', text: 'The station does not support this command.' },
    ]);
  });
});

describe('commandResultJson', () => {
  it('shows the station answer without the status of the API', () => {
    expect(
      JSON.parse(commandResultJson({ status: 'accepted', response: { status: 'Rejected' } })),
    ).toEqual({ status: 'Rejected' });
  });
});
