// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// How a simulator departs from the standard while a certificate is installed on it
// (css_stations.certificate_behavior), and the parts of the standard the installation relies on.

import 'reflect-metadata';
import crypto, { X509Certificate, webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CertificateBehavior,
  RootBehavior,
} from '@evtivity/lib/simulator-certificate-behavior';

vi.hoisted(() => {
  process.env['OCPP_SERVER_URL'] = 'ws://ocpp:7103';
  process.env['OCPP_TLS_SERVER_URL'] = 'wss://ocpp:8443';
});

import { certificateHashData } from '../lib/station-pki.js';
import { makeHarness } from './sim-harness.js';
import type { Harness, Protocol } from './sim-harness.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

interface Ca {
  pem: string;
  name: string;
  keys: CryptoKeyPair;
}

const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;

async function makeCa(
  name: string,
  issuer?: Ca,
  algorithm: typeof EC | typeof RSA = EC,
): Promise<Ca> {
  const keys = (await webcrypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: crypto.randomBytes(8).toString('hex').replace(/^./, '1'),
    subject: name,
    issuer: issuer?.name ?? name,
    notBefore: new Date(Date.now() - 86_400_000),
    notAfter: new Date(Date.now() + 86_400_000),
    signingAlgorithm: { ...EC, ...(issuer?.keys ?? keys).privateKey.algorithm },
    publicKey: keys.publicKey,
    signingKey: (issuer?.keys ?? keys).privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true),
    ],
  });
  return { pem: cert.toString('pem'), name, keys };
}

/** Signs a certificate request as the authority of the CSMS does. */
async function sign(ca: Ca, csrPem: string): Promise<string> {
  const request = new x509.Pkcs10CertificateRequest(csrPem);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: '1234',
    subject: request.subject,
    issuer: ca.name,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 86_400_000),
    signingAlgorithm: EC,
    publicKey: request.publicKey,
    signingKey: ca.keys.privateKey,
  });
  return cert.toString('pem');
}

let root: Ca;
let other: Ca;
beforeAll(async () => {
  root = await makeCa('CN=Charger CA');
  other = await makeCa('CN=Other Root');
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const PROTOCOLS: Protocol[] = ['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'];

const harness = (
  protocol: Protocol,
  certificateBehavior?: CertificateBehavior,
  config: Record<string, unknown> = {},
): Promise<Harness> =>
  makeHarness({
    protocol,
    config: {
      securityProfile: 2,
      targetUrl: 'wss://ocpp:8443',
      ...(certificateBehavior != null ? { certificateBehavior } : {}),
      ...config,
    },
  });

const rootType = (protocol: Protocol) =>
  protocol === 'ocpp1.6' ? 'CentralSystemRootCertificate' : 'CSMSRootCertificate';

const install = (h: Harness, protocol: Protocol, pem: string) =>
  h.invoke('InstallCertificate', { certificateType: rootType(protocol), certificate: pem });

const listRoots = (h: Harness, protocol: Protocol) =>
  h.invoke('GetInstalledCertificateIds', {
    certificateType: protocol === 'ocpp1.6' ? rootType(protocol) : [rootType(protocol)],
  });

const trigger = (h: Harness, protocol: Protocol) =>
  protocol === 'ocpp1.6'
    ? h.invoke('ExtendedTriggerMessage', { requestedMessage: 'SignChargePointCertificate' })
    : h.invoke('TriggerMessage', { requestedMessage: 'SignChargingStationCertificate' });

/** Triggers the request and returns it. */
async function requested(h: Harness, protocol: Protocol): Promise<Record<string, unknown>> {
  await trigger(h, protocol);
  const requests = await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(200);
    const sent = h.sent('SignCertificate');
    expect(sent).toHaveLength(1);
    return sent;
  });
  return requests[0] ?? {};
}

const requestFrom = async (h: Harness, protocol: Protocol): Promise<string> =>
  String((await requested(h, protocol))['csr']);

/** Triggers the request, signs it and sends the certificate. */
async function deliver(h: Harness, protocol: Protocol): Promise<unknown> {
  const { csr, requestId } = await requested(h, protocol);
  const chain = await sign(root, String(csr));
  return (h.p['handleCsmsCommand'] as (...args: unknown[]) => Promise<unknown>).call(
    h.sim,
    'm',
    'CertificateSigned',
    { certificateChain: chain, ...(requestId != null ? { requestId } : {}) },
  );
}

describe('the installed roots', () => {
  it.each(PROTOCOLS)('are listed with their real hash data on %s', async (protocol) => {
    const h = await harness(protocol);
    expect(await install(h, protocol, root.pem)).toEqual({ status: 'Accepted' });
    const listed = JSON.stringify(await listRoots(h, protocol));
    const cert = new X509Certificate(root.pem);
    const { issuerKeyHash, issuerNameHash, serialNumber } = certificateHashData(cert, cert);
    for (const part of [issuerKeyHash, issuerNameHash, serialNumber])
      expect(listed).toContain(part);
  });

  it.each(PROTOCOLS)('are replaced, not doubled, when sent again on %s', async (protocol) => {
    const h = await harness(protocol);
    await install(h, protocol, root.pem);
    const before = JSON.stringify(await listRoots(h, protocol));
    expect(await install(h, protocol, root.pem)).toEqual({ status: 'Accepted' });
    expect(JSON.stringify(await listRoots(h, protocol))).toBe(before);
  });
});

describe('not_supported', () => {
  it.each(PROTOCOLS)('knows none of the certificate functions on %s', async (protocol) => {
    const h = await harness(protocol, 'not_supported');
    await expect(install(h, protocol, root.pem)).rejects.toThrow('NotImplemented');
    await expect(listRoots(h, protocol)).rejects.toThrow('NotImplemented');
    expect(await trigger(h, protocol)).toEqual({ status: 'NotImplemented' });
    const values =
      protocol === 'ocpp1.6'
        ? await h.invoke('GetConfiguration', { key: ['SecurityProfile', 'CpoName'] })
        : await h.invoke('GetVariables', {
            getVariableData: [
              { component: { name: 'SecurityCtrlr' }, variable: { name: 'OrganizationName' } },
            ],
          });
    expect(JSON.stringify(values)).toMatch(
      /UnknownVariable|"unknownKey":\["SecurityProfile","CpoName"\]/,
    );
  });
});

describe('refuse_root', () => {
  it.each(PROTOCOLS)('refuses every CSMS root on %s', async (protocol) => {
    const h = await harness(protocol, 'refuse_root');
    expect(await install(h, protocol, root.pem)).toEqual({ status: 'Rejected' });
  });
});

describe('rsa_only', () => {
  it.each(PROTOCOLS)('takes only an RSA root and asks with an RSA key on %s', async (protocol) => {
    const h = await harness(protocol, 'rsa_only');
    const rsa = await makeCa('CN=RSA Root', undefined, RSA);
    expect(await install(h, protocol, root.pem)).toEqual({ status: 'Rejected' });
    expect(await install(h, protocol, rsa.pem)).toEqual({ status: 'Accepted' });
    const csr = new x509.Pkcs10CertificateRequest(await requestFrom(h, protocol));
    expect(csr.publicKey.algorithm).toMatchObject({ name: 'RSASSA-PKCS1-v1_5' });
  });
});

describe('the root behaviors', () => {
  const having = (protocol: Protocol, rootBehaviors: RootBehavior[]) =>
    harness(protocol, undefined, { rootBehaviors });
  const serialOf = ({ pem }: Ca) => new X509Certificate(pem).serialNumber.toLowerCase();

  it.each(PROTOCOLS)('keeps_newest holds the last installed root only on %s', async (protocol) => {
    const h = await having(protocol, ['keeps_newest']);
    for (const { pem } of [root, other]) {
      expect(await install(h, protocol, pem)).toEqual({ status: 'Accepted' });
    }
    const listed = JSON.stringify(await listRoots(h, protocol)).toLowerCase();
    expect(listed).toContain(serialOf(other));
    expect(listed).not.toContain(serialOf(root));
  });

  it.each(PROTOCOLS)('lists_none does not know the question on %s', async (protocol) => {
    const h = await having(protocol, ['lists_none', 'keeps_newest']);
    expect(await install(h, protocol, root.pem)).toEqual({ status: 'Accepted' });
    await expect(listRoots(h, protocol)).rejects.toThrow('NotImplemented');
  });

  it.each(PROTOCOLS)(
    'reads_at_start trusts a root from its next start on: %s',
    async (protocol) => {
      const trusted = async (behaviors: RootBehavior[]) => {
        const h = await having(protocol, behaviors);
        const anchors = vi.spyOn(h.sim.client, 'setTrustAnchors');
        await install(h, protocol, root.pem);
        const before = anchors.mock.calls.length;
        await h.sim.simulatePowerCycle();
        return [before, anchors.mock.calls.length];
      };
      expect(await trusted([])).toEqual([1, 2]);
      expect(await trusted(['reads_at_start'])).toEqual([0, 1]);
    },
  );
});

describe('one_root_only', () => {
  it.each(PROTOCOLS)(
    'takes one root and only a successor the old one signed on %s',
    async (protocol) => {
      const h = await harness(protocol, 'one_root_only');
      const key =
        protocol === 'ocpp1.6'
          ? 'AdditionalRootCertificateCheck'
          : 'SecurityCtrlr.AdditionalRootCertificateCheck';
      expect((h.p['getConfigValue'] as (k: string) => string).call(h.sim, key)).toBe('true');
      expect(await install(h, protocol, root.pem)).toEqual({ status: 'Accepted' });
      expect(await install(h, protocol, other.pem)).toEqual({ status: 'Rejected' });
      const successor = await makeCa('CN=Next Charger CA', root);
      expect(await install(h, protocol, successor.pem)).toEqual({ status: 'Accepted' });
      const listed = JSON.stringify(await listRoots(h, protocol));
      const old = new X509Certificate(root.pem);
      expect(listed).not.toContain(certificateHashData(old, old).serialNumber);
    },
  );

  it('counts the root it was provisioned with', async () => {
    const h = await harness('ocpp2.1', 'one_root_only', { caCert: other.pem });
    expect(await install(h, 'ocpp2.1', root.pem)).toEqual({ status: 'Rejected' });
  });
});

describe('the new certificate', () => {
  it.each(PROTOCOLS)('is refused with refuse_certificate on %s', async (protocol) => {
    const h = await harness(protocol, 'refuse_certificate');
    await install(h, protocol, root.pem);
    expect(await deliver(h, protocol)).toMatchObject({ status: 'Rejected' });
    expect(h.sim.client.connection.securityProfile).toBe(2);
    expect(h.p['config']).not.toHaveProperty('clientCert');
  });

  it.each(PROTOCOLS)('is installed without an answer with lose_answer on %s', async (protocol) => {
    const h = await harness(protocol, 'lose_answer');
    await install(h, protocol, root.pem);
    // Null: the simulator sends no reply.
    expect(await deliver(h, protocol)).toBeNull();
    expect((h.p['config'] as { clientCert?: string }).clientCert).toContain('BEGIN CERTIFICATE');
  });

  it.each(PROTOCOLS)(
    'is accepted and thrown away with keep_old_certificate on %s',
    async (protocol) => {
      const h = await harness(protocol, 'keep_old_certificate', {
        securityProfile: 3,
        clientCert: 'old certificate',
        clientKey: 'old key',
      });
      await install(h, protocol, root.pem);
      expect(await deliver(h, protocol)).toEqual({ status: 'Accepted' });
      expect((h.p['config'] as { clientCert?: string }).clientCert).toBe('old certificate');
    },
  );

  it.each(PROTOCOLS)(
    'is used from the next connection only with wait_for_close on %s',
    async (protocol) => {
      const h = await harness(protocol, 'wait_for_close', { securityProfile: 3 });
      await install(h, protocol, root.pem);
      expect(await deliver(h, protocol)).toEqual({ status: 'Accepted' });
      await vi.advanceTimersByTimeAsync(10_000);
      // It holds the new one, and nobody but the CSMS closes the connection.
      expect((h.p['config'] as { clientCert?: string }).clientCert).toContain('BEGIN CERTIFICATE');
      expect(h.sim.client.reconnectNow).not.toHaveBeenCalled();
      expect(h.sim.client.disconnect).not.toHaveBeenCalled();
    },
  );

  it.each(PROTOCOLS)(
    'keeps a charger away on profile 3 with never_back on %s',
    async (protocol) => {
      const h = await harness(protocol, 'never_back', { securityProfile: 3 });
      await install(h, protocol, root.pem);
      await deliver(h, protocol);
      await vi.advanceTimersByTimeAsync(2500);
      expect(h.sim.client.disconnect).toHaveBeenCalled();
      expect(h.sim.client.reconnectNow).not.toHaveBeenCalled();
    },
  );
});

describe('the switch to profile 3', () => {
  /** Tells the charger to use profile 3, and restarts a 2.x one. */
  async function switchTo3(h: Harness, protocol: Protocol): Promise<void> {
    if (protocol === 'ocpp1.6') {
      expect(await h.invoke('ChangeConfiguration', { key: 'SecurityProfile', value: '3' })).toEqual(
        { status: 'Accepted' },
      );
    } else {
      // What SetNetworkProfile and the priority list lead to (station-simulator-security.test.ts).
      const current = h.sim.client.connection;
      h.p['pendingConnections'] = () => [{ ...current, securityProfile: 3 }, current];
      await h.invoke('Reset', { type: 'OnIdle' });
    }
    await vi.advanceTimersByTimeAsync(5000);
  }

  it.each(PROTOCOLS)('reconnects with the new profile on %s', async (protocol) => {
    const h = await harness(protocol);
    await switchTo3(h, protocol);
    expect(h.sim.client.reconnectNow).toHaveBeenCalledTimes(1);
    expect(h.p['rebootCandidates']).toMatchObject([{ securityProfile: 3 }, { securityProfile: 2 }]);
  });

  it.each(PROTOCOLS)('uses the new profile after a power loss on %s', async (protocol) => {
    const h = await harness(protocol, protocol === 'ocpp1.6' ? 'needs_reset' : undefined);
    const current = h.sim.client.connection;
    h.p['pendingConnections'] = () => [{ ...current, securityProfile: 3 }, current];
    await h.sim.simulatePowerCycle();
    expect(h.p['rebootCandidates']).toMatchObject([{ securityProfile: 3 }, { securityProfile: 2 }]);
    expect(h.sim.client.reconnectNow).toHaveBeenCalledTimes(1);
  });

  it('is no reboot on 1.6: the charger reconnects by itself (A05.FR.06)', async () => {
    const h = await harness('ocpp1.6');
    await switchTo3(h, 'ocpp1.6');
    expect(h.p['rebootOnReconnect']).toBe(false);
  });

  it.each([undefined, 'needs_reset'] as const)(
    'refuses the profile it was given already on 1.6 (A05.FR.01, %s)',
    async (behavior) => {
      const h = await harness('ocpp1.6', behavior);
      const change = () => h.invoke('ChangeConfiguration', { key: 'SecurityProfile', value: '3' });
      expect(await change()).toEqual({ status: 'Accepted' });
      expect(await change()).toEqual({ status: 'Rejected' });
    },
  );

  it('waits for a reset on 1.6 with needs_reset', async () => {
    const h = await harness('ocpp1.6', 'needs_reset');
    await switchTo3(h, 'ocpp1.6');
    expect(h.sim.client.reconnectNow).not.toHaveBeenCalled();
    await h.invoke('Reset', { type: 'Soft' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.sim.client.reconnectNow).toHaveBeenCalledTimes(1);
    expect(h.p['rebootCandidates']).toMatchObject([{ securityProfile: 3 }, { securityProfile: 2 }]);
  });

  it.each(PROTOCOLS)('ends the connection for good with never_back on %s', async (protocol) => {
    const h = await harness(protocol, 'never_back');
    await switchTo3(h, protocol);
    expect(h.sim.client.disconnect).toHaveBeenCalled();
    expect(h.sim.client.reconnectNow).not.toHaveBeenCalled();
  });

  it.each(PROTOCOLS)('comes back on the old profile with fall_back on %s', async (protocol) => {
    const h = await harness(protocol, 'fall_back');
    await switchTo3(h, protocol);
    expect(h.sim.client.reconnectNow).toHaveBeenCalledTimes(1);
    expect(h.p['rebootCandidates']).toMatchObject([{ securityProfile: 2 }]);
    expect(h.p['rebootCandidates']).toHaveLength(1);
  });
});
