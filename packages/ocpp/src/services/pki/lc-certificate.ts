// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import 'reflect-metadata';
import { X509Certificate as NodeX509Certificate, webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import {
  LC_CERTIFICATE_TYPE,
  LC_CERTIFICATE_VALIDITY_DAYS,
  OTHER_CERTIFICATE_VENDOR_ID,
} from '@evtivity/lib/local-controller';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

/**
 * The Local Controller server certificate ([LC-WP] 3.3.3, 3.4; plan 8.3,
 * D12). A controller asks for it on its own connection with a
 * SignCertificateRequest that has no certificateType and the customData
 * below; the CSMS signs it only for the controller's registered DNS name.
 */

/** customData of the request and of CertificateSigned. */
export const LC_CERTIFICATE_CUSTOM_DATA = {
  vendorId: OTHER_CERTIFICATE_VENDOR_ID,
  otherCertificateType: LC_CERTIFICATE_TYPE,
} as const;

/** Whether a SignCertificateRequest asks for an LCCertificate. */
export function isLcCertificateRequest(request: {
  certificateType?: unknown;
  customData?: unknown;
}): boolean {
  const customData = request.customData as
    | { vendorId?: unknown; otherCertificateType?: unknown }
    | undefined;
  return (
    request.certificateType === undefined &&
    customData?.vendorId === OTHER_CERTIFICATE_VENDOR_ID &&
    customData.otherCertificateType === LC_CERTIFICATE_TYPE
  );
}

function sanDnsNames(extensions: readonly x509.Extension[]): string[] | null {
  const san = extensions.find(
    (e): e is x509.SubjectAlternativeNameExtension =>
      e instanceof x509.SubjectAlternativeNameExtension,
  );
  if (san == null) return null;
  const names = san.names.items;
  // Only DNS names: an IP address, URI or e-mail name widens the scope.
  if (names.some((n) => n.type !== 'dns')) return null;
  return names.map((n) => n.value.toLowerCase());
}

/**
 * Why a CSR cannot be signed as the controller's LCCertificate, or null when
 * it can: it must name exactly one DNS name in its subject alternative name,
 * the registered one, with no wildcard and no other name type (LC.019).
 */
export function lcCsrProblem(csrPem: string, dnsName: string): string | null {
  let request: x509.Pkcs10CertificateRequest;
  try {
    request = new x509.Pkcs10CertificateRequest(csrPem);
  } catch (err) {
    return `The CSR does not parse: ${err instanceof Error ? err.message : String(err)}`;
  }
  const names = sanDnsNames(request.extensions);
  if (names == null || names.length !== 1) {
    return 'The CSR must name exactly one DNS name and no other name';
  }
  if (names[0] !== dnsName.toLowerCase()) {
    return 'The CSR DNS name is not the DNS name registered for this controller';
  }
  return null;
}

/** Most validity the CSMS accepts in a signed LCCertificate: 90 days plus one day of clock skew. */
const MAX_VALIDITY_MS = (LC_CERTIFICATE_VALIDITY_DAYS + 1) * 24 * 60 * 60 * 1000;

/**
 * Why an operator-signed chain cannot go to the controller as its
 * LCCertificate, or null when it can. The leaf must carry the CSR's public
 * key, exactly the registered DNS name (no wildcard, no other name), be no CA,
 * and be valid for at most 90 days (D12).
 */
export function lcSignedChainProblem(
  chainPem: string,
  csrPem: string,
  dnsName: string,
): string | null {
  const leafPem = chainPem.split('-----END CERTIFICATE-----')[0];
  if (leafPem == null || !leafPem.includes('-----BEGIN CERTIFICATE-----')) {
    return 'No PEM certificate block found';
  }
  let leaf: x509.X509Certificate;
  let request: x509.Pkcs10CertificateRequest;
  try {
    leaf = new x509.X509Certificate(`${leafPem}-----END CERTIFICATE-----`);
    request = new x509.Pkcs10CertificateRequest(csrPem);
    new NodeX509Certificate(`${leafPem}-----END CERTIFICATE-----`);
  } catch (err) {
    return `The certificate does not parse: ${err instanceof Error ? err.message : String(err)}`;
  }
  const leafKey = Buffer.from(leaf.publicKey.rawData).toString('base64');
  const csrKey = Buffer.from(request.publicKey.rawData).toString('base64');
  if (leafKey !== csrKey) return 'The certificate does not carry the public key of the CSR';
  const names = sanDnsNames(leaf.extensions);
  if (names?.length !== 1 || names[0] !== dnsName.toLowerCase()) {
    return 'The certificate must name exactly the registered DNS name';
  }
  const basic = leaf.getExtension(x509.BasicConstraintsExtension);
  if (basic?.ca === true) return 'The certificate is a CA certificate';
  if (leaf.notAfter.getTime() - leaf.notBefore.getTime() > MAX_VALIDITY_MS) {
    return `The certificate is valid for more than ${String(LC_CERTIFICATE_VALIDITY_DAYS)} days`;
  }
  return null;
}
