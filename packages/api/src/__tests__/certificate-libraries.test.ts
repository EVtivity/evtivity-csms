// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The API signs certificates and checks passkeys in one process. Both use @peculiar/x509,
// whose versions share one tsyringe container of algorithms: with two versions, the one that
// loads second got the objects of the first and no certificate could be made ("Cannot get
// schema for 'AlgorithmIdentifier' target"). The API loads the passkeys first, as this file
// does; certificate-libraries-reversed.test.ts has the other order.

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');

describe('the certificate libraries', () => {
  it('are installed once each', () => {
    const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, unknown>;
    };
    const copies = new Map<string, string[]>();
    for (const place of Object.keys(lock.packages)) {
      const name = /(?:^|\/)node_modules\/(@peculiar\/[^/]+|tsyringe|asn1js)$/.exec(place)?.[1];
      if (name != null) copies.set(name, [...(copies.get(name) ?? []), place]);
    }
    for (const name of ['@peculiar/x509', '@peculiar/asn1-schema', 'tsyringe', 'asn1js']) {
      expect([...copies.keys()]).toContain(name);
    }
    expect(
      [...copies.values()].filter((places) => places.length > 1),
      'Two versions of a certificate library break each other: no certificate can be made once ' +
        'both are loaded. Use the versions @simplewebauthn/server asks for in every package.',
    ).toEqual([]);
  });

  it('makes authorities and signs a certificate after the passkeys were loaded', async () => {
    await import('@simplewebauthn/server');
    const { doCertificateWork, EXPECTED_WORK } = await import('./helpers/certificate-work.js');
    const work = await doCertificateWork();
    expect(work).toMatchObject(EXPECTED_WORK);
    expect(work.contractCertificates).toBeGreaterThan(0);
  }, 30_000);
});
