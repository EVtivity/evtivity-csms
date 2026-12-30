// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every sign-in the server accepts is one the minute check can end (safety rule S24). A certificate
// that CERTIFICATE_PROOFS leaves out does not compile (connection-proofs.ts); this guards the rest.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (file: string): string =>
  readFileSync(new URL(`../server/${file}`, import.meta.url), 'utf8');

describe('the proofs of a connection', () => {
  it('names the station in every accepted sign-in, so that a blocked one is found', () => {
    const accepted = source('middleware/authenticate.ts')
      .split('authenticated: true,')
      .slice(1)
      .map((result) => /stationDbId: ([\w.]+)/.exec(result.slice(0, result.indexOf('};')))?.[1]);
    // The one without a station is the server without a database, in tests only.
    expect(accepted.sort()).toEqual(['null', ...accepted.slice(1).fill('station.id')]);
    expect(accepted.length).toBeGreaterThan(4);
  });

  it('checks every session, whether it has a certificate, a managed one, or none', () => {
    const server = source('ocpp-server.ts');
    expect(server).toContain('takeProofs(session, auth)');
    expect(server).not.toMatch(/\.managed\b/);
    expect(source('connection-proofs.ts')).not.toMatch(/\.managed\b/);
  });
});
