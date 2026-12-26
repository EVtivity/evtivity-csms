// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A driver reads one sentence for every way a session can end. A stop reason the list does
// not know would blame the charger.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CSMS_STOP_REASONS,
  OCPP_STOP_REASONS,
  SESSION_END_REASONS,
  sessionEndReason,
} from '../session-end-reason.js';

const ROOT = path.join(import.meta.dirname, '../../../..');
const json = (file: string) =>
  JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as Record<string, never>;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (['node_modules', 'dist', 'generated', 'migrations'].includes(e.name)) return [];
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return e.name.startsWith('__') ? [] : sources(file);
    return e.name.endsWith('.ts') && !e.name.includes('.test.') ? [file] : [];
  });
}

describe('stop reasons', () => {
  it('lists every reason of the OCPP schemas', () => {
    const v16 = json('schemas/ocpp-1.6/StopTransaction.json') as unknown as {
      properties: { reason: { enum: string[] } };
    };
    const v21 = json('schemas/ocpp-2.1/TransactionEventRequest.json') as unknown as {
      definitions: { ReasonEnumType: { enum: string[] } };
    };
    const all = new Set([...v16.properties.reason.enum, ...v21.definitions.ReasonEnumType.enum]);
    expect([...OCPP_STOP_REASONS].sort()).toEqual([...all].sort());
  });

  it('knows every reason written as text in the services', () => {
    const written = ['api', 'database', 'ocpp', 'payments', 'services', 'worker'].flatMap((name) =>
      sources(path.join(ROOT, 'packages', name, 'src')).flatMap((file) =>
        [
          ...readFileSync(file, 'utf8').matchAll(/SET(?:(?!WHERE)[^`])*?stopped_reason = '(\w+)'/g),
        ].map((match) => match[1]),
      ),
    );
    expect(written).toContain('AnonymousSession');
    expect(
      written.filter((r) => !(CSMS_STOP_REASONS as readonly string[]).includes(r ?? '')),
    ).toEqual([]);
  });

  it('blames the charger only for what the charger or a lost connection ended', () => {
    const blamed = [...OCPP_STOP_REASONS, ...CSMS_STOP_REASONS].filter(
      (reason) => sessionEndReason(reason) === 'charger',
    );
    expect(blamed.sort()).toEqual([
      'EndRequestFailed',
      'GhostRecovered',
      'HardReset',
      'ImmediateReset',
      'Other',
      'Reboot',
      'SoftReset',
      'StaleSession',
      'Superseded',
    ]);
    expect(sessionEndReason('SomethingNew')).toBe('charger');
    expect(sessionEndReason('')).toBeNull();
  });

  it('names the fleet for a limit or a scope of the fleet', () => {
    expect(
      ['UsageLimit', 'AccountCreditLimit', 'CardMonthlyLimit'].map((r) => sessionEndReason(r)),
    ).toEqual(['fleet_limit', 'fleet_limit', 'fleet_limit']);
    expect(sessionEndReason('CardChargeScope')).toBe('fleet_scope');
  });

  it.each(['en', 'de', 'es', 'zh', 'zh-TW'])('has a sentence for each in the portal (%s)', (l) => {
    const texts = (
      json(`packages/portal/src/i18n/locales/${l}.json`) as unknown as {
        sessionEndReason: Record<string, string>;
      }
    ).sessionEndReason;
    expect(SESSION_END_REASONS.filter((reason) => (texts[reason] ?? '') === '')).toEqual([]);
  });
});
