// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The hash data against what the simulator reports for each algorithm: worker integration
// certificate-install.

import crypto, { X509Certificate } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  authorityRoot,
  listedHash,
  listsRoot,
  rootFingerprint,
  rootFit,
  rootHash,
  serverRoot,
} from '../charger-roots.js';
import { makeAuthority } from './helpers/root-certificate.js';
import type { TestAuthority } from './helpers/root-certificate.js';

let root: TestAuthority;
let sub: TestAuthority;
let other: TestAuthority;

beforeAll(async () => {
  root = await makeAuthority('CN=Root,O=Org', undefined, '00ab12');
  sub = await makeAuthority('CN=Sub', root);
  other = await makeAuthority('CN=Other', undefined, '0c');
});

/** The key bits of an EC P-256 key: the last 65 bytes of its SPKI. */
const keyBits = (pem: string) =>
  new X509Certificate(pem).publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);

describe('rootHash (OCPP CertificateHashDataType)', () => {
  it.each(['SHA256', 'SHA384', 'SHA512'] as const)('hashes name and key with %s', (algorithm) => {
    const hash = rootHash(root.pem, algorithm);
    const name = algorithm.toLowerCase();
    expect(hash.issuerKeyHash).toBe(
      crypto.createHash(name).update(keyBits(root.pem)).digest('hex'),
    );
    // The DER name stands in the certificate as it was hashed.
    const der = new X509Certificate(root.pem).raw;
    const found = Array.from(der, (_byte, at) => der.subarray(at)).some((rest) => {
      const length = 2 + (rest[1] ?? 0);
      const part = rest.subarray(0, length);
      return crypto.createHash(name).update(part).digest('hex') === hash.issuerNameHash;
    });
    expect(found).toBe(true);
    expect(hash).toMatchObject({ hashAlgorithm: algorithm, serialNumber: 'ab12' });
  });
});

describe('listsRoot', () => {
  const entry = (hash: object, certificateType = 'CSMSRootCertificate') => ({
    certificateType,
    certificateHashData: hash,
  });

  it('finds the root in the algorithm the charger used, in any letter case', () => {
    const hash = rootHash(root.pem, 'SHA512');
    const upper = {
      ...hash,
      issuerKeyHash: hash.issuerKeyHash.toUpperCase(),
      issuerNameHash: hash.issuerNameHash.toUpperCase(),
      serialNumber: '00AB12',
    };
    expect(listsRoot([entry(rootHash(other.pem, 'SHA256')), entry(upper)], root.pem)).toBe(true);
  });

  it('accepts a charger that hashes the name in its own way, or the whole key structure', () => {
    const hash = rootHash(root.pem, 'SHA256');
    const wholeKey = crypto
      .createHash('sha256')
      .update(new X509Certificate(root.pem).publicKey.export({ format: 'der', type: 'spki' }))
      .digest('hex');
    expect(listsRoot([entry({ ...hash, issuerNameHash: 'ff' })], root.pem)).toBe(true);
    expect(listsRoot([entry({ ...hash, issuerKeyHash: wholeKey })], root.pem)).toBe(true);
  });

  it('tells a root of the same name and serial number with another key from an unclear one', () => {
    const hash = rootHash(root.pem, 'SHA256');
    const twin = entry({ ...hash, issuerKeyHash: 'ff' });
    const unclear = entry({ ...hash, issuerNameHash: 'ff', issuerKeyHash: 'ff' });
    expect([twin, unclear].map((e) => rootFit(e, root.pem))).toEqual([null, 'unclear']);
    expect(listsRoot([twin, unclear], root.pem)).toBe(false);
  });

  it('does not take another root, another serial number or another certificate type for it', () => {
    const hash = rootHash(root.pem, 'SHA256');
    expect(listsRoot([entry(rootHash(other.pem, 'SHA256'))], root.pem)).toBe(false);
    expect(listsRoot([entry({ ...hash, serialNumber: '1' })], root.pem)).toBe(false);
    expect(listsRoot([entry(hash, 'V2GRootCertificate')], root.pem)).toBe(false);
    expect(listsRoot([entry({ ...hash, hashAlgorithm: 'MD5' })], root.pem)).toBe(false);
    expect(listsRoot([], root.pem)).toBe(false);
  });
});

describe('authorityRoot', () => {
  it('is the authority itself, or the root above it', () => {
    expect(authorityRoot(root.pem, null)).toBe(new X509Certificate(root.pem).toString());
    expect(authorityRoot(sub.pem, `${other.pem}\n${root.pem}`)).toBe(
      new X509Certificate(root.pem).toString(),
    );
  });

  it('is null without a root', () => {
    expect(authorityRoot(sub.pem, null)).toBeNull();
    expect(authorityRoot(sub.pem, other.pem)).toBeNull();
  });
});

describe('serverRoot', () => {
  const process = (pem: string | null) => ({
    config: { serverCertificate: { fingerprint: 'AA', root: pem } },
  });

  it('is what the running OCPP servers report', () => {
    expect(serverRoot([process(root.pem), process(root.pem)], '')).toEqual({
      agreed: true,
      pem: new X509Certificate(root.pem).toString(),
    });
  });

  it('is the root the operator uploaded when no server knows it', () => {
    expect(serverRoot([process(null)], `text\n${root.pem}`)).toEqual({
      agreed: true,
      pem: new X509Certificate(root.pem).toString(),
    });
    expect(serverRoot([process(null)], '')).toEqual({ agreed: true, pem: null });
    expect(serverRoot([process(null)], 'no certificate')).toEqual({ agreed: true, pem: null });
  });

  it('is open while the servers show certificates of different roots', () => {
    expect(serverRoot([process(root.pem), process(other.pem)], '')).toEqual({
      agreed: false,
      pem: null,
    });
  });
});

describe('rootFingerprint', () => {
  it('is the SHA-256 fingerprint, and null for no certificate', () => {
    expect(rootFingerprint(root.pem)).toBe(new X509Certificate(root.pem).fingerprint256);
    expect(rootFingerprint(null)).toBeNull();
  });
});

describe('listedHash', () => {
  const data = {
    hashAlgorithm: 'SHA256',
    issuerNameHash: 'AB',
    issuerKeyHash: 'CD',
    serialNumber: '001F',
  };
  const entry = (hash: object, certificateType = 'CSMSRootCertificate') => ({
    certificateType,
    certificateHashData: hash,
  });

  it('writes the hash data of a CSMS root in one spelling', () => {
    expect(listedHash(entry(data))).toEqual({
      hashAlgorithm: 'SHA256',
      issuerNameHash: 'ab',
      issuerKeyHash: 'cd',
      serialNumber: '1f',
    });
  });

  it('takes nothing else', () => {
    expect(listedHash(entry(data, 'V2GRootCertificate'))).toBeNull();
    expect(listedHash(entry({ ...data, hashAlgorithm: 'MD5' }))).toBeNull();
    expect(listedHash(entry({ ...data, issuerKeyHash: undefined }))).toBeNull();
    expect(listedHash({ certificateType: 'CSMSRootCertificate' })).toBeNull();
    expect(listedHash(null)).toBeNull();
  });
});
