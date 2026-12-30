// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which accepted certificates become a row of the station. Against the database: integrations
// 106-station-certificate-signing and 166-charger-auto-sign.

import 'reflect-metadata';
import type postgres from 'postgres';
import { beforeEach, expect, it, vi } from 'vitest';

const { insert } = vi.hoisted(() => ({ insert: vi.fn(() => Promise.resolve(1)) }));
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  writeAudit: () => Promise.resolve(),
}));
vi.mock('@evtivity/services/station-certificate-row', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/station-certificate-row')>()),
  insertStationCertificate: insert,
}));

import { generateChargerCa, issueChargerCertificate } from '../services/pki/charger-ca.js';
import { recordCertificateSignedAnswer } from '../services/pki/station-certificate-signing.js';
import { makeRequest } from './helpers/charger-request.js';

const NAME = 'CHARGER-1';

/** A database without the certificate, with these requests of the station. */
function database(requests: string[]): postgres.Sql {
  const query = (strings: TemplateStringsArray) =>
    Promise.resolve(
      strings.join('').includes('SELECT csr FROM pki_csr_requests')
        ? requests.map((csr) => ({ csr }))
        : [],
    );
  return Object.assign(query, {
    begin: (work: (tx: unknown) => unknown) => Promise.resolve(work(query)),
  }) as unknown as postgres.Sql;
}

async function signed(csr: string): Promise<string> {
  const made = await generateChargerCa('Test Charging', [], new Date(), { rsa: false });
  const ca = { id: 'cca_1', organizationName: 'Test Charging', chain: null, ...made };
  return (await issueChargerCertificate(ca, csr, NAME, new Date(), [])).chainPem;
}

const accept = (requests: string[], chain: string, type: string) =>
  recordCertificateSignedAnswer(database(requests), 'sta_1', chain, type, {
    status: 'Accepted',
    reason: null,
  });

beforeEach(() => {
  insert.mockClear();
});

it('stores a sign-in certificate only for a key the station asked with', async () => {
  const [own, other] = [await makeRequest(NAME), await makeRequest(NAME)];
  const foreign = await signed(other);
  await accept([], foreign, 'ChargingStationCertificate');
  await accept([own], foreign, 'ChargingStationCertificate');
  expect(insert).not.toHaveBeenCalled();
  await accept([other, own], await signed(own), 'ChargingStationCertificate');
  expect(insert).toHaveBeenCalledTimes(1);
});

it.each(['V2GCertificate', 'LCCertificate'])('stores a %s without a request', async (type) => {
  await accept([], await signed(await makeRequest(NAME)), type);
  expect(insert).toHaveBeenCalledTimes(1);
});
