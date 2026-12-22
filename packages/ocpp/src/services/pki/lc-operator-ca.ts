// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The operator CA that signs Local Controller server certificates
// (LCCertificate, plan 8.3 and the operator CA decision of 2026-12-15). It is
// its own chain: never the local ISO 15118 contract CA (pnc.local.caEnc) and
// never a station client certificate CA. The CSMS holds its key in the
// encrypted setting localController.operatorCaEnc; no API reply, audit row or
// log line carries the key. Stations trust its certificate (InstallCertificate
// CSMSRootCertificate, [LC-WP] 3.8.1), so a controller's server certificate
// it signs is accepted by its members.

// @peculiar/x509 resolves its algorithm providers through tsyringe.
import 'reflect-metadata';
import crypto, { webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, NameConstraints } from '@peculiar/asn1-x509';
import { client } from '@evtivity/database';
import { createLogger, decryptSettingOrNull, tryParseJson } from '@evtivity/lib';
import {
  LC_CERTIFICATE_VALIDITY_DAYS,
  LC_OPERATOR_CA_SETTING_KEY,
  LOCAL_CONTROLLER_DNS_NAME,
  servedHostsFromEnv,
} from '@evtivity/lib/local-controller';
import { lcCsrProblem, lcSignedChainProblem } from './lc-certificate.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const logger = createLogger('lc-operator-ca');

const DAY_MS = 24 * 60 * 60 * 1000;
/** A generated CA is valid for 10 years. */
const GENERATED_CA_YEARS = 10;
/** Clock skew allowance: a certificate starts one minute before it is made. */
const SKEW_MS = 60_000;

export type LcOperatorCaSource = 'generated' | 'uploaded';

/** The stored CA: its certificate and its PKCS#8 private key, both PEM. */
export interface LcOperatorCa {
  version: 1;
  source: LcOperatorCaSource;
  createdAt: string;
  certificate: string;
  privateKey: string;
  /**
   * The controller domain suffix (`lc.example.com`, no leading dot): the CA
   * signs only names under it. Null for a bundle stored before it existed,
   * which then signs nothing until the CA is set up again.
   */
  dnsSuffix: string | null;
}

/** What the API shows of the CA: never the key. */
export interface LcOperatorCaInfo {
  source: LcOperatorCaSource;
  createdAt: string;
  dnsSuffix: string | null;
  subject: string;
  serialNumber: string;
  validFrom: string;
  validTo: string;
  /** PEM certificate (public), the one stations install as CSMSRootCertificate. */
  certificate: string;
  /** The key is ECDSA P-256, which OCA advises to replace (advisory 2026-001). */
  weakCurve: boolean;
}

interface SigningAlgorithm {
  importParams: EcKeyImportParams | RsaHashedImportParams;
  sign: EcdsaParams | Algorithm;
}

const CURVES: Record<string, { curve: string; hash: string }> = {
  prime256v1: { curve: 'P-256', hash: 'SHA-256' },
  secp384r1: { curve: 'P-384', hash: 'SHA-384' },
  secp521r1: { curve: 'P-521', hash: 'SHA-512' },
};

/** The WebCrypto algorithm of a private key: ECDSA P-256, P-384, P-521 or RSA of 2048 bits or more. */
function signingAlgorithmOf(key: crypto.KeyObject): SigningAlgorithm | null {
  if (key.asymmetricKeyType === 'ec') {
    const named = CURVES[key.asymmetricKeyDetails?.namedCurve ?? ''];
    if (named == null) return null;
    return {
      importParams: { name: 'ECDSA', namedCurve: named.curve },
      sign: { name: 'ECDSA', hash: named.hash },
    };
  }
  if (key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) {
    return {
      importParams: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      sign: { name: 'RSASSA-PKCS1-v1_5' },
    };
  }
  return null;
}

/** 16 random octets with the high bit cleared, so the INTEGER is positive. */
function randomSerial(): string {
  const bytes = crypto.randomBytes(16);
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  return bytes.toString('hex');
}

function pemBlocks(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

/** Why a controller domain suffix is not usable, or null: a hostname, no leading dot, no wildcard. */
export function lcDnsSuffixProblem(suffix: string): string | null {
  if (!LOCAL_CONTROLLER_DNS_NAME.test(suffix)) {
    return 'dnsSuffix must be a domain such as lc.example.com, without a leading dot';
  }
  return null;
}

/** Whether a name is a subdomain of the suffix (never the suffix itself). */
export function isUnderDnsSuffix(dnsName: string, suffix: string): boolean {
  return dnsName.toLowerCase().endsWith(`.${suffix.toLowerCase()}`);
}

/** A critical Name Constraints extension that permits only DNS names in the suffix (RFC 5280 4.2.1.10). */
function nameConstraintsExtension(suffix: string): x509.Extension {
  const value = new NameConstraints({
    permittedSubtrees: new GeneralSubtrees([
      new GeneralSubtree({ base: new GeneralName({ dNSName: suffix }) }),
    ]),
  });
  return new x509.Extension('2.5.29.30', true, AsnConvert.serialize(value));
}

/**
 * Why a CA certificate's Name Constraints do not limit it to the suffix, or
 * null: the extension must be critical, permit at least one subtree, and every
 * permitted subtree must be the DNS name of the suffix (security review AZ-L3).
 * Members install the CA as a CSMS root, so an unconstrained CA could vouch
 * for any host, the CSMS itself included.
 */
export function lcNameConstraintsProblem(
  cert: x509.X509Certificate,
  suffix: string,
): string | null {
  const extension = cert.getExtension('2.5.29.30');
  if (extension == null || !extension.critical) {
    return `The CA certificate must carry a critical Name Constraints extension permitting only ${suffix}`;
  }
  let value: NameConstraints;
  try {
    value = AsnConvert.parse(extension.value, NameConstraints);
  } catch {
    // fail-open: an unreadable extension is refused with this reason
    return 'The Name Constraints extension does not parse';
  }
  const permitted: GeneralSubtree[] =
    value.permittedSubtrees == null ? [] : Array.from(value.permittedSubtrees);
  const wanted = suffix.toLowerCase();
  const allSuffix =
    permitted.length > 0 &&
    permitted.every((subtree) => {
      const dns = subtree.base.dNSName?.toLowerCase().replace(/^\./, '');
      return dns === wanted;
    });
  if (!allSuffix) {
    return `The Name Constraints of the CA certificate must permit only DNS names under ${suffix}`;
  }
  return null;
}

/**
 * Why a stored CA bundle must not sign, or null (security review AUTH-I2 and
 * PL-I4): the bundle seeded from seed.config.json skips the upload route, so
 * every read checks what the upload checks, except the remaining validity: a
 * suffix, a CA certificate with keyCertSign and Name Constraints on that
 * suffix, and a supported private key that belongs to the certificate.
 */
export function lcOperatorCaBundleProblem(ca: LcOperatorCa): string | null {
  if (ca.dnsSuffix == null) return 'The CA has no controller domain suffix';
  const suffixProblem = lcDnsSuffixProblem(ca.dnsSuffix);
  if (suffixProblem != null) return suffixProblem;
  let cert: x509.X509Certificate;
  let nodeCert: crypto.X509Certificate;
  let key: crypto.KeyObject;
  try {
    cert = new x509.X509Certificate(ca.certificate);
    nodeCert = new crypto.X509Certificate(ca.certificate);
    key = crypto.createPrivateKey({ key: ca.privateKey, format: 'pem' });
  } catch {
    // fail-open: an unreadable bundle is refused with this reason, the key never quoted
    return 'The CA certificate or key does not parse';
  }
  if (cert.getExtension(x509.BasicConstraintsExtension)?.ca !== true) {
    return 'The certificate is not a CA certificate';
  }
  const usage = cert.getExtension(x509.KeyUsagesExtension);
  if (usage == null || (usage.usages & x509.KeyUsageFlags.keyCertSign) === 0) {
    return 'The certificate has no keyCertSign key usage';
  }
  const constraints = lcNameConstraintsProblem(cert, ca.dnsSuffix);
  if (constraints != null) return constraints;
  if (signingAlgorithmOf(key) == null || !nodeCert.checkPrivateKey(key)) {
    return 'The private key is not supported or does not belong to the certificate';
  }
  return null;
}

/**
 * Generates a CA: an ECDSA P-384 key pair (OCA Security Advisory 2026-001 asks
 * to move away from P-256) and a self-signed certificate valid
 * for 10 years, basicConstraints CA (path length 0: it signs only leaf
 * certificates), keyCertSign, and Name Constraints permitting only DNS names
 * under the controller domain suffix.
 */
export async function generateLcOperatorCa(
  dnsSuffix: string,
  now: Date = new Date(),
): Promise<LcOperatorCa> {
  const suffix = dnsSuffix.toLowerCase();
  const suffixProblem = lcDnsSuffixProblem(suffix);
  if (suffixProblem != null) throw new Error(suffixProblem);
  const algorithm = { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384' };
  const keys = (await webcrypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const notBefore = new Date(now.getTime() - SKEW_MS);
  const notAfter = new Date(notBefore);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + GENERATED_CA_YEARS);
  const name = `CN=Local Controller CA ${now.toISOString().slice(0, 10)}`;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerial(),
    subject: name,
    issuer: name,
    notBefore,
    notAfter,
    signingAlgorithm: algorithm,
    publicKey: keys.publicKey,
    signingKey: keys.privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      nameConstraintsExtension(suffix),
    ],
  });
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  const privateKey = crypto
    .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
  return {
    version: 1,
    source: 'generated',
    createdAt: now.toISOString(),
    certificate: cert.toString('pem'),
    privateKey,
    dnsSuffix: suffix,
  };
}

/**
 * Checks an uploaded CA certificate and private key (PEM). Returns the CA to
 * store, or the reason it is refused: exactly one certificate, a CA
 * (basicConstraints CA true) with keyCertSign and a critical Name Constraints
 * extension permitting only the suffix (security review AZ-L3), valid now and for at least
 * another 90 days (one full LCCertificate), a private key that is not
 * encrypted, is ECDSA P-256, P-384, P-521 or RSA of 2048 bits or more, and
 * matches the certificate. The reason never quotes the key.
 */
export function checkUploadedLcOperatorCa(
  certificatePem: string,
  privateKeyPem: string,
  dnsSuffix: string,
  now: Date = new Date(),
): { ca: LcOperatorCa } | { problem: string } {
  const suffix = dnsSuffix.toLowerCase();
  const suffixProblem = lcDnsSuffixProblem(suffix);
  if (suffixProblem != null) return { problem: suffixProblem };
  const blocks = pemBlocks(certificatePem);
  if (blocks.length !== 1) return { problem: 'Provide exactly one PEM certificate' };
  const pem = blocks[0] ?? '';
  let cert: x509.X509Certificate;
  let nodeCert: crypto.X509Certificate;
  try {
    cert = new x509.X509Certificate(pem);
    nodeCert = new crypto.X509Certificate(pem);
  } catch {
    // fail-open: an unparseable upload is refused with this reason
    return { problem: 'The certificate does not parse' };
  }
  const basic = cert.getExtension(x509.BasicConstraintsExtension);
  if (basic?.ca !== true) return { problem: 'The certificate is not a CA certificate' };
  const usage = cert.getExtension(x509.KeyUsagesExtension);
  if (usage == null || (usage.usages & x509.KeyUsageFlags.keyCertSign) === 0) {
    return { problem: 'The certificate has no keyCertSign key usage' };
  }
  const constraints = lcNameConstraintsProblem(cert, suffix);
  if (constraints != null) return { problem: constraints };
  const t = now.getTime();
  if (cert.notBefore.getTime() > t || cert.notAfter.getTime() <= t) {
    return { problem: 'The certificate is not valid now' };
  }
  if (cert.notAfter.getTime() - t < LC_CERTIFICATE_VALIDITY_DAYS * DAY_MS) {
    return {
      problem: `The certificate expires within ${String(LC_CERTIFICATE_VALIDITY_DAYS)} days`,
    };
  }
  let key: crypto.KeyObject;
  try {
    key = crypto.createPrivateKey({ key: privateKeyPem, format: 'pem' });
  } catch {
    // fail-open: an unparseable key is refused with this reason, never quoted
    return { problem: 'The private key does not parse (an encrypted key is not supported)' };
  }
  if (signingAlgorithmOf(key) == null) {
    return { problem: 'The private key must be ECDSA P-256, P-384, P-521 or RSA of 2048 bits' };
  }
  if (!nodeCert.checkPrivateKey(key)) {
    return { problem: 'The private key does not belong to the certificate' };
  }
  return {
    ca: {
      version: 1,
      source: 'uploaded',
      createdAt: now.toISOString(),
      certificate: cert.toString('pem'),
      privateKey: key.export({ format: 'pem', type: 'pkcs8' }),
      dnsSuffix: suffix,
    },
  };
}

/** The stored CA from its decrypted JSON, or null when it is not one. */
export function parseLcOperatorCa(json: string): LcOperatorCa | null {
  const value = tryParseJson(json) as Partial<LcOperatorCa> | undefined;
  if (
    value?.version !== 1 ||
    (value.source !== 'generated' && value.source !== 'uploaded') ||
    typeof value.createdAt !== 'string' ||
    typeof value.certificate !== 'string' ||
    typeof value.privateKey !== 'string' ||
    (value.dnsSuffix != null && typeof value.dnsSuffix !== 'string')
  ) {
    return null;
  }
  return {
    version: 1,
    source: value.source,
    createdAt: value.createdAt,
    certificate: value.certificate,
    privateKey: value.privateKey,
    dnsSuffix: value.dnsSuffix ?? null,
  };
}

/** The public view of the CA. */
export function describeLcOperatorCa(ca: LcOperatorCa): LcOperatorCaInfo {
  const cert = new x509.X509Certificate(ca.certificate);
  return {
    source: ca.source,
    createdAt: ca.createdAt,
    dnsSuffix: ca.dnsSuffix,
    subject: cert.subject,
    serialNumber: cert.serialNumber,
    validFrom: cert.notBefore.toISOString(),
    validTo: cert.notAfter.toISOString(),
    certificate: ca.certificate,
    weakCurve:
      new crypto.X509Certificate(ca.certificate).publicKey.asymmetricKeyDetails?.namedCurve ===
      'prime256v1',
  };
}

/**
 * Reads the CA from its setting, or null when none is stored. A stored value
 * that does not decrypt or parse is reported as an error and read as null, so
 * a CSR stays queued for the operator (fail closed: nothing is signed).
 */
export async function readLcOperatorCa(encryptionKey: string): Promise<LcOperatorCa | null> {
  const rows = await client<Array<{ value: unknown }>>`
    SELECT value FROM settings WHERE key = ${LC_OPERATOR_CA_SETTING_KEY}
  `;
  try {
    const json = decryptSettingOrNull(rows[0]?.value, encryptionKey);
    if (json == null) return null;
    const ca = parseLcOperatorCa(json);
    if (ca == null) {
      logger.error('The stored Local Controller CA is not a valid bundle');
      return null;
    }
    const problem = lcOperatorCaBundleProblem(ca);
    if (problem != null) {
      logger.error({ problem }, 'The stored Local Controller CA is refused');
      return null;
    }
    return ca;
  } catch {
    // fail-open: no CA means nothing is signed; the error is not logged to keep ciphertext out
    logger.error('The stored Local Controller CA does not decrypt');
    return null;
  }
}

/**
 * Signs a controller CSR with the operator CA as its LCCertificate. The CSR
 * must verify and pass `lcCsrProblem` (exactly the registered DNS name). The
 * leaf: the CSR key, subject CN and one DNS name (the registered one), no CA,
 * serverAuth, 90 days (never past the CA's own expiry). The chain is the leaf
 * then the CA certificate; it passes `lcSignedChainProblem` before it is
 * returned. Throws with a reason when it cannot sign.
 */
export async function signLcCsrWithOperatorCa(
  ca: LcOperatorCa,
  csrPem: string,
  dnsName: string,
  now: Date = new Date(),
  servedHosts: readonly string[] = servedHostsFromEnv(),
): Promise<string> {
  // Checked again at signing (CSMS review I2): a host the CSMS serves, added to
  // the configuration after the name was registered, is never signed.
  if (servedHosts.includes(dnsName.toLowerCase())) {
    throw new Error('The DNS name is a host the CSMS serves');
  }
  // The CA signs only names under its controller domain suffix, uploaded CAs included.
  if (ca.dnsSuffix == null) {
    throw new Error('The Local Controller CA has no controller domain suffix: set it up again');
  }
  if (!isUnderDnsSuffix(dnsName, ca.dnsSuffix)) {
    throw new Error(`The DNS name is not under the controller domain suffix ${ca.dnsSuffix}`);
  }
  const problem = lcCsrProblem(csrPem, dnsName);
  if (problem != null) throw new Error(problem);
  const request = new x509.Pkcs10CertificateRequest(csrPem);
  if (!(await request.verify())) throw new Error('The CSR signature does not verify');
  const caCert = new x509.X509Certificate(ca.certificate);
  const keyObject = crypto.createPrivateKey({ key: ca.privateKey, format: 'pem' });
  const algorithm = signingAlgorithmOf(keyObject);
  if (algorithm == null) throw new Error('The CA key type is not supported');
  const der = keyObject.export({ format: 'der', type: 'pkcs8' });
  const signingKey = (await webcrypto.subtle.importKey(
    'pkcs8',
    der,
    algorithm.importParams,
    false,
    ['sign'],
  )) as CryptoKey;
  const notBefore = new Date(now.getTime() - SKEW_MS);
  let notAfter = new Date(notBefore.getTime() + LC_CERTIFICATE_VALIDITY_DAYS * DAY_MS);
  if (notAfter > caCert.notAfter) notAfter = caCert.notAfter;
  if (notAfter <= now) throw new Error('The CA has expired');
  const name = dnsName.toLowerCase();
  const publicKey = await request.publicKey.export();
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerial(),
    subject: `CN=${name}`,
    issuer: caCert.subject,
    notBefore,
    notAfter,
    signingAlgorithm: algorithm.sign,
    publicKey: request.publicKey,
    signingKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      // digitalSignature, plus keyEncipherment for an RSA key (TLS 1.2 RSA key exchange).
      publicKey.algorithm.name === 'ECDSA'
        ? new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true)
        : new x509.KeyUsagesExtension(
            x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment,
            true,
          ),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: name }]),
      await x509.SubjectKeyIdentifierExtension.create(publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(caCert),
    ],
  });
  const chain = `${leaf.toString('pem')}\n${caCert.toString('pem')}\n`;
  const chainProblem = lcSignedChainProblem(chain, csrPem, dnsName);
  if (chainProblem != null) throw new Error(chainProblem);
  return chain;
}
