// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Makes both authorities of the API, signs a certificate with one and reads everything back.
// Loads nothing but the OCPP package, so the caller decides what was loaded before it.

import './certificate-env.js';
import { X509Certificate, webcrypto } from 'node:crypto';
import {
  createLocalContractCa,
  describeLocalContractCa,
  generateLcOperatorCa,
  parseLocalContractCa,
  signLcCsrWithOperatorCa,
} from '@evtivity/ocpp';
import * as x509 from '@peculiar/x509';

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const DNS_NAME = 'lc-1.controllers.example.com';

export interface CertificateWork {
  contractCertificates: number;
  signedFor: string | undefined;
  signedByAuthority: boolean;
}

export async function doCertificateWork(): Promise<CertificateWork> {
  const contractCa = parseLocalContractCa(JSON.stringify(await createLocalContractCa()));
  if (contractCa == null) throw new Error('The contract authority cannot be read back');

  const operatorCa = await generateLcOperatorCa('controllers.example.com');
  const keys = (await webcrypto.subtle.generateKey(ALGORITHM, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const request = await x509.Pkcs10CertificateRequestGenerator.create({
    name: `CN=${DNS_NAME}`,
    keys,
    signingAlgorithm: ALGORITHM,
    extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: DNS_NAME }])],
  });
  const chain = await signLcCsrWithOperatorCa(operatorCa, request.toString('pem'), DNS_NAME);
  const leaf = new X509Certificate(chain);
  return {
    contractCertificates: describeLocalContractCa(contractCa).length,
    signedFor: leaf.subjectAltName,
    signedByAuthority: leaf.verify(new X509Certificate(operatorCa.certificate).publicKey),
  };
}

export const EXPECTED_WORK = {
  signedFor: `DNS:${DNS_NAME}`,
  signedByAuthority: true,
};
