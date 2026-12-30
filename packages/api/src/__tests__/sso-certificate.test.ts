// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isEmailDomain, isSsoEntryPoint } from '@evtivity/lib/sso-settings';
import { readSsoCertificate, ssoCertificateText } from '../lib/sso-certificate.js';
import { IDP_CERT } from './helpers/idp-certificates.js';

describe('readSsoCertificate', () => {
  const end = new Date(new X509Certificate(IDP_CERT).validTo);

  it('reads PEM and the bare base64 of a provider, with the end of validity', () => {
    const bare = IDP_CERT.replace(/-----[A-Z ]+-----|\s/g, '');
    expect(readSsoCertificate(IDP_CERT)).toEqual({ expiresAt: end });
    expect(readSsoCertificate(`\n${IDP_CERT}\n`)).toEqual({ expiresAt: end });
    expect(readSsoCertificate(bare)).toEqual({ expiresAt: end });
  });

  it('takes a public key, which has no end', () => {
    const key = new X509Certificate(IDP_CERT).publicKey.export({ type: 'spki', format: 'pem' });
    expect(readSsoCertificate(key)).toEqual({ expiresAt: null });
  });

  it('stores the certificate or public key without the text around it', () => {
    const key = new X509Certificate(IDP_CERT).publicKey.export({ type: 'spki', format: 'pem' });
    expect(ssoCertificateText(`Our provider\n${IDP_CERT.trim()}`)).toBe(IDP_CERT.trim());
    expect(ssoCertificateText(`Our provider\n${key}`)).toBe(key.trim());
    expect(ssoCertificateText(' MIIB ')).toBe('MIIB');
    expect(readSsoCertificate(`Our provider\n${IDP_CERT}`)).toEqual({ expiresAt: end });
  });

  it('refuses a certificate with its private key', () => {
    expect(
      readSsoCertificate(
        `${IDP_CERT}\n-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n`,
      ),
    ).toBeNull();
  });

  it.each(['', 'nonsense', '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'])(
    'refuses "%s"',
    (value) => {
      expect(readSsoCertificate(value)).toBeNull();
    },
  );
});

describe('single sign-on addresses', () => {
  it('takes https, and http on this machine only', () => {
    expect(isSsoEntryPoint('https://idp.example.com/sso/saml')).toBe(true);
    expect(isSsoEntryPoint('http://localhost:8080/saml')).toBe(true);
    for (const bad of ['', 'not a url', 'http://idp.example.com', 'javascript:alert(1)']) {
      expect(isSsoEntryPoint(bad), bad).toBe(false);
    }
  });

  it('takes email domains', () => {
    expect(isEmailDomain('mail.example.com')).toBe(true);
    for (const bad of ['@@', 'example', '@example.com', 'a b.com']) {
      expect(isEmailDomain(bad), bad).toBe(false);
    }
  });
});
