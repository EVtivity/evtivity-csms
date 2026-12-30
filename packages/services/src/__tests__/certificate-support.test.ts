// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

// The station reported ItemsPerMessage[GetVariables] 50.
vi.mock('@evtivity/database', () => ({
  db: { select: () => ({ from: () => ({ where: () => Promise.resolve([{ value: '50' }]) }) }) },
  chargingStations: {},
  stationConfigurations: {},
}));

import type { CommandResult } from '../ocpp-command.js';
import { checkCertificateSupport, commandOutcome } from '../certificate-support.js';

const HOSTS = ['ocpp.example.com', 'localhost'];
const station = (over: object = {}) => ({
  id: 'sta_1',
  stationId: 'CS-1',
  ocppProtocol: 'ocpp2.1',
  securityProfile: 2,
  ocppEndpointUrl: 'wss://chargers.example.com:8443',
  ...over,
});

const ok = (response: Record<string, unknown>): CommandResult => ({ commandId: 'c', response });
const error = (text: string, more: Partial<CommandResult> = {}): CommandResult => ({
  commandId: 'c',
  error: text,
  ...more,
});
const NOT_KNOWN = error('CALLERROR NotImplemented: no');

type Replies = Record<string, CommandResult | Record<string, string>>;

/** A charger that answers with `replies`; a map of values answers GetVariables. */
function charger(replies: Replies) {
  const sent: string[] = [];
  const send = (
    _id: string,
    action: string,
    payload: Record<string, unknown>,
    version?: string,
  ): Promise<CommandResult> => {
    sent.push(version == null ? action : `${action} ${version}`);
    const reply = replies[action] ?? NOT_KNOWN;
    if (action !== 'GetVariables' || 'commandId' in reply) {
      return Promise.resolve(reply as CommandResult);
    }
    const items = payload['getVariableData'] as {
      component: { name: string };
      variable: { name: string };
    }[];
    return Promise.resolve(
      ok({
        getVariableResult: items.map((item) => {
          const value = reply[item.variable.name];
          return {
            ...item,
            attributeStatus: value == null ? 'UnknownVariable' : 'Accepted',
            ...(value == null ? {} : { attributeValue: value }),
          };
        }),
      }),
    );
  };
  return { send, sent };
}

const VALUES = {
  OrganizationName: 'Org',
  AdditionalRootCertificateCheck: 'false',
  MaxCertificateChainSize: '5600',
  NetworkConfigurationPriority: '1,2',
  OcppCsmsUrl: 'wss://chargers.example.com:8443/ocpp',
};
const NONE_INSTALLED = ok({ status: 'NotFound' });

describe('checkCertificateSupport on 2.x', () => {
  it('reads what the installation needs and changes nothing', async () => {
    const { send, sent } = charger({
      GetVariables: VALUES,
      GetInstalledCertificateIds: NONE_INSTALLED,
    });
    expect(await checkCertificateSupport(station(), HOSTS, send)).toEqual({
      command: 'check_support',
      outcome: 'accepted',
      detail: null,
      support: { oneRootOnly: false, maxChainLength: 5600, listsRoots: true },
    });
    expect(sent).toEqual(['GetVariables', 'GetVariables', 'GetInstalledCertificateIds']);
  });

  it('reads that a charger allows one root only', async () => {
    const values = { ...VALUES, AdditionalRootCertificateCheck: 'TRUE' };
    const { send } = charger({ GetVariables: values, GetInstalledCertificateIds: NONE_INSTALLED });
    expect((await checkCertificateSupport(station(), HOSTS, send)).support?.oneRootOnly).toBe(true);
  });

  it('counts a charger that lists no roots as supported when it has an organization name', async () => {
    const { send } = charger({ GetVariables: VALUES });
    expect(await checkCertificateSupport(station(), HOSTS, send)).toMatchObject({
      outcome: 'accepted',
      support: { listsRoots: false },
    });
  });

  it('is not supported when it knows neither certificates nor an organization name', async () => {
    const { send } = charger({ GetVariables: {} });
    expect(
      await checkCertificateSupport(station({ ocppProtocol: 'ocpp2.0.1' }), HOSTS, send),
    ).toMatchObject({
      outcome: 'not_supported',
    });
  });

  it.each([
    ['wss://controller.site.example:9443', true],
    ['wss://CHARGERS.example.com', false],
    ['wss://ocpp.example.com/x', false],
    ['not a url', false],
  ])('compares the server the charger names with the one it reached: %s', async (url, other) => {
    const values = { ...VALUES, OcppCsmsUrl: url };
    const { send } = charger({ GetVariables: values, GetInstalledCertificateIds: NONE_INSTALLED });
    const answer = await checkCertificateSupport(station(), HOSTS, send);
    expect(answer.otherServer ?? false).toBe(other);
    expect(answer.outcome).toBe('accepted');
  });

  it('does not ask a charger on profile 3 or on 2.0.1 for its server', async () => {
    for (const of of [station({ securityProfile: 3 }), station({ ocppProtocol: 'ocpp2.0.1' })]) {
      const { send, sent } = charger({
        GetVariables: VALUES,
        GetInstalledCertificateIds: NONE_INSTALLED,
      });
      await checkCertificateSupport(of, HOSTS, send);
      expect(sent).toEqual(['GetVariables', 'GetInstalledCertificateIds']);
    }
  });

  it('gives a missing answer back as one', async () => {
    const late = error('No response', { timedOut: true });
    const first = charger({ GetVariables: late });
    expect((await checkCertificateSupport(station(), HOSTS, first.send)).outcome).toBe('no_answer');
    const last = charger({ GetVariables: VALUES, GetInstalledCertificateIds: late });
    expect((await checkCertificateSupport(station(), HOSTS, last.send)).outcome).toBe('no_answer');
  });
});

describe('checkCertificateSupport on 1.6', () => {
  const of = station({ ocppProtocol: 'ocpp1.6' });
  const configuration = (values: Record<string, string>) =>
    ok({
      configurationKey: Object.entries(values).map(([key, value]) => ({
        key,
        value,
        readonly: false,
      })),
      unknownKey: [],
    });

  it('reads the keys of the Security Whitepaper', async () => {
    const { send, sent } = charger({
      GetConfiguration: configuration({
        SecurityProfile: '2',
        CpoName: 'Org',
        AdditionalRootCertificateCheck: 'true',
        CertificateSignedMaxChainSize: '3000',
      }),
      GetInstalledCertificateIds: NONE_INSTALLED,
    });
    expect(await checkCertificateSupport(of, HOSTS, send)).toMatchObject({
      outcome: 'accepted',
      support: { oneRootOnly: true, maxChainLength: 3000, listsRoots: true },
    });
    expect(sent).toEqual(['GetConfiguration ocpp1.6', 'GetInstalledCertificateIds']);
  });

  it('is not supported without the key SecurityProfile', async () => {
    const { send } = charger({
      GetConfiguration: configuration({ CpoName: 'Org' }),
      GetInstalledCertificateIds: NONE_INSTALLED,
    });
    expect((await checkCertificateSupport(of, HOSTS, send)).outcome).toBe('not_supported');
  });
});

describe('commandOutcome', () => {
  it.each([
    [ok({}), 'accepted'],
    [error('x', { timedOut: true }), 'no_answer'],
    [error('x', { replyLost: true }), 'no_answer'],
    [error('Station offline', { offline: true }), 'offline'],
    [error('x', { queued: true }), 'offline'],
    [error('CALLERROR NotImplemented: x'), 'not_supported'],
    [error('CALLERROR NotSupported: x'), 'not_supported'],
    [error('x', { code: 'OCPP_VERSION_MISMATCH' }), 'not_supported'],
    [error('CALLERROR InternalError: x'), 'refused'],
    [error('Connection closed', { notSent: true }), 'not_sent'],
    [error('Timeout waiting to send Reset', { notSent: true }), 'not_sent'],
    [error('Station offline', { offline: true, notSent: true }), 'offline'],
    [error('Internal error sending command'), 'not_sent'],
    // Whatever else happened, the command may have arrived.
    [error('something new'), 'no_answer'],
  ] as const)('%j is %s', (result, outcome) => {
    expect(commandOutcome(result)).toBe(outcome);
  });
});
