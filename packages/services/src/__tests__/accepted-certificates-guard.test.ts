// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which certificates let a charger in through a Local Controller is decided in one place
// (accepted-certificates.ts, safety rule S27): the OCPP server and the list the controllers get go by
// it. A second rule beside it would say something else one day.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
/** What a rule of its own would read: the state or the end of a certificate, or the state of its authority. */
const OWN_RULE = /\bsc\.(?:status|valid_to)\b|charger_certificate_authorities/;

describe('the certificates that count behind a Local Controller', () => {
  it('are asked from the one rule by the list of the controllers', () => {
    const source = read('services/src/controller-trust.ts');
    const list = source.slice(
      0,
      source.indexOf('/** What a charger behind a controller connects to. */'),
    );
    expect(list).toContain('certificatesOfStations(');
    expect(list).toContain('authoritiesForControllers(');
    expect(list).not.toMatch(OWN_RULE);
  });

  it('are asked from the one rule by the sign-in at the OCPP server', () => {
    const source = read('ocpp/src/server/middleware/authenticate.ts');
    const start = source.search(/function memberCertificate\b/);
    expect(start).toBeGreaterThan(0);
    const signIn = source.slice(start, source.indexOf('\n}\n', start));
    expect(signIn).toContain('certificatesShown(');
    expect(signIn).not.toMatch(OWN_RULE);
  });
});
