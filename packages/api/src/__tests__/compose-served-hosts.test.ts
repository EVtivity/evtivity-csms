// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The api and ocpp services of docker-compose.yml name the same served hosts:
 * the API checks controller names and the Local
 * Controller CA suffix against them, the OCPP server checks automatic signing.
 * A host only one of them knows lets the other sign a certificate for it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CSMS_SERVED_HOST_ENV } from '@evtivity/lib/local-controller';

const COMPOSE = fileURLToPath(new URL('../../../../docker-compose.yml', import.meta.url));

interface Compose {
  services: Record<string, { environment?: Record<string, unknown> }>;
}

describe('docker-compose.yml served hosts (PL-L1)', () => {
  const compose = parse(readFileSync(COMPOSE, 'utf8'), { merge: true }) as Compose;

  it('gives the api and ocpp services the same served-host values', () => {
    const api = compose.services['api']?.environment ?? {};
    const ocpp = compose.services['ocpp']?.environment ?? {};
    // Compose has one web address for chargers, so no OCPP_PUBLIC_URL beside it.
    const names = CSMS_SERVED_HOST_ENV.filter((name) => name !== 'OCPP_PUBLIC_URL');
    expect(names).toHaveLength(6);
    for (const name of names) {
      expect(api[name], `api ${name}`).toBeTypeOf('string');
      expect([name, api[name]]).toEqual([name, ocpp[name]]);
    }
  });
});
