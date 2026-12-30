// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate at the web address of the chargers, read from real TLS servers.

import 'reflect-metadata';
import crypto, { webcrypto } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import * as x509 from '@peculiar/x509';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { probeStationAddress, readAddressProblem } from '../charger-address.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

describe('the connection to the web address of the chargers', () => {
  let identity: { cert: string; key: string };
  const open: net.Server[] = [];

  beforeAll(async () => {
    const keys = (await webcrypto.subtle.generateKey(EC, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: '01',
      name: 'CN=ocpp.example.com',
      notBefore: new Date(Date.now() - 1000),
      notAfter: new Date(Date.now() + 86_400_000),
      signingAlgorithm: EC,
      keys,
      extensions: [
        new x509.SubjectAlternativeNameExtension([
          { type: 'dns', value: 'localhost' },
          { type: 'ip', value: '127.0.0.1' },
        ]),
      ],
    });
    const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
    identity = {
      cert: cert.toString('pem'),
      key: crypto
        .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
        .export({ format: 'pem', type: 'pkcs8' }),
    };
  });

  afterEach(() => {
    for (const server of open.splice(0)) server.close();
  });

  async function listen(server: net.Server): Promise<number> {
    open.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as net.AddressInfo).port;
  }

  it('reads the certificate the web address shows and the names on it', async () => {
    const port = await listen(tls.createServer(identity));
    await expect(probeStationAddress(`wss://localhost:${String(port)}/`)).resolves.toEqual({
      fingerprint: new crypto.X509Certificate(identity.cert).fingerprint256,
      names: ['ocpp.example.com', 'localhost', '127.0.0.1'],
    });
  });

  it('says what keeps an installation from starting: another certificate or another host', async () => {
    const port = String(await listen(tls.createServer(identity)));
    const own = new crypto.X509Certificate(identity.cert).fingerprint256;
    const at = (host: string, fingerprint: string) =>
      readAddressProblem({
        instances: [
          {
            config: {
              stationTlsUrl: `wss://${host}:${port}`,
              serverCertificate: { fingerprint, root: null },
            },
          },
        ] as never,
      });
    await expect(at('localhost', own)).resolves.toBeNull();
    await expect(at('localhost', 'AA')).resolves.toBe('address_ends_encryption');
    // Another name of the same machine, which the certificate does not carry.
    await expect(at('localhost.', own)).resolves.toBe('address_other_host');
    await expect(readAddressProblem({ instances: [] })).resolves.toBeNull();
  });

  it('answers unreachable for a closed port, a server without TLS and one that never answers', async () => {
    const closed = await listen(net.createServer());
    open.splice(0)[0]?.close();
    const plain = await listen(net.createServer((socket) => socket.end('no TLS')));
    const silent = await listen(net.createServer((socket) => socket.unref()));
    for (const port of [closed, plain, silent]) {
      await expect(probeStationAddress(`wss://127.0.0.1:${String(port)}`, 300)).resolves.toBe(
        'unreachable',
      );
    }
  });
});
