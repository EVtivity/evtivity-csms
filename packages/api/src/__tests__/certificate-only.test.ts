// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { certificatesOnly, keepCertificatesOnly } from '../lib/certificate-only.js';
import { IDP_CERT } from './helpers/idp-certificates.js';

const CERT = IDP_CERT.trim();
const KEY = '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----';

describe('certificatesOnly', () => {
  it('returns the certificates without the text around them', () => {
    expect(certificatesOnly(`Subject: our root\n${CERT}\nnote`)).toBe(CERT);
    expect(certificatesOnly(CERT)).toBe(CERT);
  });

  it('leaves a text without a certificate to the check of the route', () => {
    expect(certificatesOnly('text')).toBe('text');
  });

  it('refuses a private key without quoting it', () => {
    expect(() => certificatesOnly(`${CERT}\n${KEY}`)).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'CERTIFICATE_ONLY',
        message: expect.not.stringContaining('MIIB'),
      }),
    );
  });
});

describe('keepCertificatesOnly', () => {
  it('cleans the fields sent and leaves the others as they are', () => {
    const body: { clientCert?: string | null; caCert?: string | null; name: string } = {
      clientCert: `note\n${CERT}`,
      caCert: null,
      name: 'SIM',
    };
    keepCertificatesOnly(body, 'clientCert', 'caCert');
    expect(body).toEqual({ clientCert: CERT, caCert: null, name: 'SIM' });
  });
});
