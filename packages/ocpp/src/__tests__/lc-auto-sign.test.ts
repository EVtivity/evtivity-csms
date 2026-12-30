// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The authority of the Local Controllers signs for no name that stands on the certificate of a
// running OCPP process. The signing itself: integration 225-local-controllers.

import 'reflect-metadata';
import { webcrypto } from 'node:crypto';
import type postgres from 'postgres';
import { beforeEach, expect, it, vi } from 'vitest';
import * as x509 from '@peculiar/x509';
import type { PubSubClient } from '@evtivity/lib';

const { fleet, stored } = vi.hoisted(() => ({
  fleet: { instances: [] as unknown[] },
  stored: { ca: null as object | null },
}));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  getOcppFleetHealth: () => Promise.resolve(fleet),
  isLocalControllerEnabled: () => Promise.resolve(true),
  writeAudit: () => Promise.resolve(),
}));
vi.mock('../services/pki/lc-operator-ca.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/pki/lc-operator-ca.js')>()),
  readLcOperatorCa: () => Promise.resolve(stored.ca),
}));

import { autoSignLcCertificate } from '../services/pki/lc-auto-sign.js';
import { generateLcOperatorCa } from '../services/pki/lc-operator-ca.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const NAME = 'ocpp-tls.chargers.example';
const publish = vi.fn(() => Promise.resolve());
const pubsub = { publish, subscribe: vi.fn(), close: vi.fn() } as unknown as PubSubClient;

async function database(): Promise<postgres.Sql> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const request = await x509.Pkcs10CertificateRequestGenerator.create({
    name: 'CN=LC01',
    keys: (await webcrypto.subtle.generateKey(algorithm, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair,
    signingAlgorithm: algorithm,
    extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: NAME }])],
  });
  const row = {
    id: 1,
    csr: request.toString('pem'),
    request_id: null,
    station_db_id: 'sta_1',
    station_id: 'LC-1',
    dns_name: NAME,
    other_certificate_enabled: true,
    auto_sign_held: false,
  };
  return (() => Promise.resolve([row])) as unknown as postgres.Sql;
}

beforeEach(async () => {
  publish.mockClear();
  stored.ca = await generateLcOperatorCa('chargers.example');
});

it('refuses a controller name that is on the certificate of the OCPP server', async () => {
  fleet.instances = [{ config: { servedHosts: [NAME] } }];
  expect(await autoSignLcCertificate(await database(), pubsub, 1, 'key', [])).toBe('failed');
  expect(publish).not.toHaveBeenCalled();
});

it('refuses a name a wildcard certificate of a process covers', async () => {
  fleet.instances = [{ config: { servedHosts: [`*${NAME.slice(NAME.indexOf('.'))}`] } }];
  expect(await autoSignLcCertificate(await database(), pubsub, 1, 'key', [])).toBe('failed');
  expect(publish).not.toHaveBeenCalled();
});

it('signs for a name no process serves', async () => {
  fleet.instances = [{ config: { servedHosts: ['ocpp-tls.other.example'] } }];
  expect(await autoSignLcCertificate(await database(), pubsub, 1, 'key', [])).toBe('signed');
});
