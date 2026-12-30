// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import 'reflect-metadata';
import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as x509 from '@peculiar/x509';

const clientMock = vi.fn();

const client = (...args: unknown[]): unknown => clientMock(...args);
vi.mock('@evtivity/database', () => ({
  client: Object.assign(client, { begin: (run: (tx: typeof client) => unknown) => run(client) }),
}));

const { isValidCsr, markCsrFailed, recordCsrRequest } =
  await import('../../../services/pki/csr-requests.js');

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

async function makeCsr(): Promise<string> {
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = (await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair;
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({
    name: 'CN=CS-001,O=EVtivity',
    keys,
    signingAlgorithm: alg,
  });
  return csr.toString('pem');
}

beforeEach(() => {
  clientMock.mockReset();
});

describe('isValidCsr', () => {
  it('accepts a PEM PKCS#10 request with a valid signature', async () => {
    expect(await isValidCsr(await makeCsr())).toBe(true);
  });

  it('refuses text that is not a CSR', async () => {
    expect(await isValidCsr('csr-data')).toBe(false);
    expect(
      await isValidCsr(
        '-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----',
      ),
    ).toBe(false);
  });

  it('refuses a CSR whose signature does not verify', async () => {
    const pem = await makeCsr();
    const der = Buffer.from(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''), 'base64');
    der[der.length - 5] = (der[der.length - 5] ?? 0) ^ 0xff;
    const broken = `-----BEGIN CERTIFICATE REQUEST-----\n${der.toString('base64')}\n-----END CERTIFICATE REQUEST-----`;
    expect(await isValidCsr(broken)).toBe(false);
  });
});

describe('recordCsrRequest', () => {
  const request = { stationDbId: 'sta_1', csr: 'pem', certificateType: 'V2GCertificate' as const };
  const call = (i: number): { text: string; values: unknown[] } => {
    const [strings, ...values] = clientMock.mock.calls[i] as [string[], ...unknown[]];
    return { text: strings.join('?'), values };
  };

  it('ends the older open requests of the type and stores the new one as pending', async () => {
    clientMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    clientMock.mockResolvedValueOnce([{ id: 8 }]);
    expect(await recordCsrRequest({ ...request, requestId: 4 })).toBe(8);
    expect(call(1).text).toContain("SET status = 'expired'");
    expect(call(1).values).toEqual(['sta_1', 'V2GCertificate']);
    expect(call(2).text).toContain("'pending'");
    expect(call(2).values).toEqual(['pem', 'V2GCertificate', 'sta_1', 4, null, null]);
  });

  it('keeps the security profile the request came on, also when it is repeated', async () => {
    clientMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    clientMock.mockResolvedValueOnce([{ id: 8 }]);
    await recordCsrRequest({ ...request, requestId: 4, securityProfile: 0 });
    expect(call(2).text).toContain('security_profile');
    expect(call(2).values.at(-1)).toBe(0);
    clientMock.mockResolvedValueOnce([{ id: 8 }]);
    await recordCsrRequest({ ...request, requestId: 5, securityProfile: 2 });
    expect(call(3).text).toContain('security_profile = ?');
    expect(call(3).values).toContain(2);
  });

  it('keeps the open row of a request the station repeats', async () => {
    clientMock.mockResolvedValueOnce([{ id: 7 }]);
    expect(await recordCsrRequest({ ...request, requestId: 5 })).toBe(7);
    expect(clientMock).toHaveBeenCalledTimes(1);
  });
});

describe('markCsrFailed', () => {
  it('rejects only an open CSR and keeps the reason', async () => {
    clientMock.mockResolvedValueOnce([]);
    await markCsrFailed(8, 'Hubject CSR signing failed: 500');
    const [strings, ...values] = clientMock.mock.calls[0] as [string[], ...unknown[]];
    expect(strings.join('?')).toContain("status IN ('pending', 'submitted')");
    expect(values).toEqual(['Hubject CSR signing failed: 500', 8]);
  });
});
