// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the log says when the authority cannot sign (safety rule S9: never the private key). The
// signing itself: integration v21/166-charger-auto-sign.

import type postgres from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSubClient } from '@evtivity/lib';

const { logged, fleet } = vi.hoisted(() => ({
  logged: [] as unknown[],
  fleet: { instances: [{ config: { trustedAuthorities: ['AA'] } }] as unknown[] },
}));

vi.mock('@evtivity/lib', async (importOriginal) => {
  const log = (...args: unknown[]) => {
    logged.push(...args);
  };
  return {
    ...(await importOriginal<typeof import('@evtivity/lib')>()),
    createLogger: () => ({ debug: log, info: log, warn: log, error: log }),
  };
});
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  getOcppFleetHealth: () => Promise.resolve(fleet),
}));

import { encryptString } from '@evtivity/lib';
import { autoSignChargerCertificate } from '../services/pki/charger-auto-sign.js';
import { generateChargerCa } from '../services/pki/charger-ca.js';
import { makeRequest } from './helpers/charger-request.js';

const KEY = 'test-encryption-key-32chars-long!';
const publish = vi.fn(() => Promise.resolve());
const pubsub = { publish, subscribe: vi.fn(), close: vi.fn() } as unknown as PubSubClient;

/** Answers the authority, then the pending request and the facts of the decision. */
function database(privateKeyEnc: string, certificate: string, csr: string): postgres.Sql {
  const sql = (strings: TemplateStringsArray): Promise<unknown[]> => {
    const text = strings.join('?');
    if (text.includes('FROM charger_certificate_authorities')) {
      return Promise.resolve([
        {
          id: 'cca_1',
          organization_name: 'Org',
          certificate,
          chain: null,
          private_key_enc: privateKeyEnc,
          fingerprint: 'AA',
        },
      ]);
    }
    if (text.includes('FROM pki_csr_requests')) {
      return Promise.resolve([{ csr, request_id: null, station_id: 'sta_1', ocpp_id: 'CS-1' }]);
    }
    if (text.includes('AS run_open')) {
      return Promise.resolve([
        {
          identity: 'CS-1',
          serial_number: null,
          blocked: false,
          run_open: true,
          own_certificate: false,
          name_used: false,
          signed_last_24h: 0,
        },
      ]);
    }
    return Promise.resolve([]);
  };
  return Object.assign(sql, {
    begin: (run: (tx: unknown) => Promise<unknown>) => run(sql),
  }) as unknown as postgres.Sql;
}

beforeEach(() => {
  logged.length = 0;
  publish.mockClear();
});

describe('autoSignChargerCertificate', () => {
  it.each([
    ['is no key at all', 'TOP-SECRET not a key'],
    ['is a broken PEM', '-----BEGIN PRIVATE KEY-----\nTOP-SECRET\n-----END PRIVATE KEY-----'],
  ])('logs no part of a private key that %s, and sends nothing', async (_name, privateKey) => {
    const { certificate } = await generateChargerCa('Org', [], new Date());
    const sql = database(encryptString(privateKey, KEY), certificate, await makeRequest('CS-1'));
    const outcome = await autoSignChargerCertificate(
      sql,
      pubsub,
      1,
      { securityProfile: 2, clientCertificateId: null },
      KEY,
    );
    expect(outcome).toBe('failed');
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain('SECRET');
    expect(publish).not.toHaveBeenCalled();
  });

  it('says that the encryption key changed, without the stored value', async () => {
    const enc = encryptString('TOP-SECRET', 'another key');
    const sql = database(enc, '', '');
    const outcome = await autoSignChargerCertificate(
      sql,
      pubsub,
      1,
      { securityProfile: 2, clientCertificateId: null },
      KEY,
    );
    expect(outcome).toBe('failed');
    const text = JSON.stringify(logged);
    expect(text).toContain('SETTINGS_ENCRYPTION_KEY');
    expect(text).not.toContain(enc);
  });
});
