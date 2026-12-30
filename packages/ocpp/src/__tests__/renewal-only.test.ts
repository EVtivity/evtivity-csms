// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one list of what goes to a station with an expired, allowed certificate, against every action
// of the three OCPP versions: a new action is refused until somebody puts it on the list.

import { describe, expect, it } from 'vitest';
import { ActionRegistry as V16 } from '@evtivity/ocpp-protocol/generated/v1_6/registry';
import { ActionRegistry as V201 } from '@evtivity/ocpp-protocol/generated/v2_0_1/registry';
import { ActionRegistry as V21 } from '@evtivity/ocpp-protocol/generated/v2_1/registry';
import { RENEWAL_COMMANDS, assertRenewalOnly } from '../server/renewal-only.js';
import type { SessionState } from '../server/session-state.js';

const session = (expired: boolean): SessionState =>
  ({ clientCertificate: { id: 1, managed: true, expired, use: null } }) as SessionState;
/** A payload each action may carry in a renewal. */
const PAYLOADS: Record<string, Record<string, unknown>> = {
  SetVariables: {
    setVariableData: [
      {
        component: { name: 'SecurityCtrlr' },
        variable: { name: 'OrganizationName' },
        attributeValue: 'X',
      },
    ],
  },
  ChangeConfiguration: { key: 'CpoName', value: 'X' },
};
const passes = (action: string, expired = true, payload = PAYLOADS[action] ?? {}): boolean => {
  try {
    assertRenewalOnly(session(expired), action, payload);
    return true;
  } catch {
    return false;
  }
};
const BOTH_2X = [
  'CertificateSigned',
  'GetInstalledCertificateIds',
  'GetVariables',
  'InstallCertificate',
  'SetVariables',
  'TriggerMessage',
];

describe('a station with an expired certificate that an operator allowed', () => {
  it.each<[string, object, string[]]>([
    [
      'OCPP 1.6',
      V16,
      [
        'CertificateSigned',
        'ChangeConfiguration',
        'ExtendedTriggerMessage',
        'GetConfiguration',
        'GetInstalledCertificateIds',
        'InstallCertificate',
        'TriggerMessage',
      ],
    ],
    ['OCPP 2.0.1', V201, BOTH_2X],
    ['OCPP 2.1', V21, BOTH_2X],
  ])('gets these actions of %s, and no other', (_name, registry, allowed) => {
    const actions = Object.keys(registry);
    expect(actions.length).toBeGreaterThan(30);
    expect(actions.filter((action) => passes(action)).sort()).toEqual(allowed);
  });

  it('is the only one that is limited', () => {
    for (const action of Object.keys(V21)) expect(passes(action, false), action).toBe(true);
    expect(() => {
      assertRenewalOnly({} as SessionState, 'Reset', {});
    }).not.toThrow();
  });

  it('has no action on its list that no version knows', () => {
    const known = new Set([V16, V201, V21].flatMap((registry) => Object.keys(registry)));
    expect([...RENEWAL_COMMANDS].filter((action) => !known.has(action))).toEqual([]);
  });

  it('gets no other variable than the organization, in no version', () => {
    const set = (...names: [string, string][]) => ({
      setVariableData: names.map(([component, variable]) => ({
        component: { name: component },
        variable: { name: variable },
        attributeValue: 'X',
      })),
    });
    const organization: [string, string] = ['SecurityCtrlr', 'OrganizationName'];
    expect(passes('SetVariables', true, set(organization))).toBe(true);
    for (const other of [
      ['WebPaymentsCtrlr', 'SharedSecret'],
      ['SecurityCtrlr', 'BasicAuthPassword'],
      ['OCPPCommCtrlr', 'OrganizationName'],
    ] as [string, string][]) {
      expect(passes('SetVariables', true, set(other)), other.join('.')).toBe(false);
      // Not beside the allowed one either.
      expect(passes('SetVariables', true, set(organization, other))).toBe(false);
    }
    for (const payload of [set(), {}]) expect(passes('SetVariables', true, payload)).toBe(false);
    for (const key of ['AuthorizationKey', 'SecurityProfile', 'cponame', undefined]) {
      expect(passes('ChangeConfiguration', true, { key, value: 'X' }), String(key)).toBe(false);
    }
    // A connection with a valid certificate gets everything.
    expect(passes('SetVariables', false, set(['WebPaymentsCtrlr', 'SharedSecret']))).toBe(true);
  });
});
