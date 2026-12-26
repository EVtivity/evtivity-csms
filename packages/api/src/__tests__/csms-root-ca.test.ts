// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { normalizeCsmsRootCa } from '../lib/csms-root-ca.js';

const dir = mkdtempSync(join(tmpdir(), 'csms-root-ca-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function certificate(name: string, ca: boolean): { cert: string; key: string } {
  const [key, crt] = [join(dir, `${name}.key`), join(dir, `${name}.crt`)];
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '2',
      '-subj',
      `/CN=${name}`,
      '-keyout',
      key,
      '-out',
      crt,
      '-addext',
      `basicConstraints=critical,CA:${ca ? 'TRUE' : 'FALSE'}`,
    ],
    { stdio: 'ignore' },
  );
  return { cert: readFileSync(crt, 'utf8'), key: readFileSync(key, 'utf8') };
}

describe('localController.csmsRootCa', () => {
  const root = certificate('root', true);
  const second = certificate('second', true);

  it('takes one to four CA certificates, or nothing', () => {
    expect(normalizeCsmsRootCa('')).toBe('');
    expect(normalizeCsmsRootCa(` ${root.cert}\n\n${second.cert}`)).toBe(
      `${root.cert.trim()}\n${second.cert.trim()}\n`,
    );
    expect(normalizeCsmsRootCa(root.cert.repeat(5))).toBeNull();
  });

  it('refuses what a controller could not use, and a private key', () => {
    expect(normalizeCsmsRootCa(certificate('leaf', false).cert)).toBeNull();
    expect(normalizeCsmsRootCa(`${root.cert}${root.key}`)).toBeNull();
    expect(
      normalizeCsmsRootCa('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'),
    ).toBeNull();
    expect(normalizeCsmsRootCa(root.cert, new Date('2020-01-01'))).toBeNull();
    for (const value of [null, 5, 'text']) expect(normalizeCsmsRootCa(value)).toBeNull();
  });
});
