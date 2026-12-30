// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A certificate the operator signed by hand, outside of the CSMS. One from an authority the CSMS
// signs with is stored like one the CSMS signed itself, after the same checks, and a run that waits
// for it sends it when it may. A certificate of any other authority goes the way it always went
// (station-certificate-signing.ts).

import 'reflect-metadata';
import { X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import type postgres from 'postgres';
import { everyOcppProcessTrusts, getOcppFleetHealth } from '@evtivity/database';
import type { PubSubClient } from '@evtivity/lib';
import { certificateBlocks } from './ca-common.js';
import { CHARGER_CERTIFICATE_TYPE, allServedHosts, readCsrFacts } from './charger-auto-sign.js';
import { chargerChain, ownChargerName } from './charger-ca.js';
import {
  publishSignedCertificate,
  sendSignedCertificate,
  signedChainProblem,
  storeSignedCertificate,
} from './station-certificate-signing.js';
import type { SendSignedCertificateResult } from './station-certificate-signing.js';

export const HAND_SIGN_PROBLEMS = [
  /** Not of the authority that signs now. */
  'other_authority',
  /** Its name is not the one of the charger, or it holds the name of a host. */
  'other_name',
  'is_authority',
  'not_for_clients',
  'outlives_authority',
  /** Longer than the charger takes. */
  'chain_too_long',
  /** An OCPP server process does not trust the authority yet. */
  'not_trusted_yet',
  /** The charger is blocked. */
  'blocked',
  /** The charger asked on security profile 0: without a password, so anybody may have asked. */
  'without_password',
] as const;
export type HandSignProblem = (typeof HAND_SIGN_PROBLEMS)[number];

const CLIENT_AUTHENTICATION = '1.3.6.1.5.5.7.3.2';
const ANY_USAGE = '2.5.29.37.0';

interface AuthorityRow {
  id: string;
  status: 'signing' | 'trusted' | 'removed';
  certificate: string;
  chain: string | null;
  fingerprint: string;
  signs_by_hand: boolean;
}

/** What is wrong with the certificate itself; its name is compared with the station later. */
function certificateProblem(
  leaf: x509.X509Certificate,
  authority: x509.X509Certificate,
): HandSignProblem | null {
  if (leaf.getExtension(x509.BasicConstraintsExtension)?.ca === true) return 'is_authority';
  const usage = leaf.getExtension(x509.KeyUsagesExtension);
  if (usage != null && (usage.usages & x509.KeyUsageFlags.digitalSignature) === 0) {
    return 'not_for_clients';
  }
  const extended = leaf.getExtension(x509.ExtendedKeyUsageExtension)?.usages.map(String);
  if (extended != null && ![CLIENT_AUTHENTICATION, ANY_USAGE].some((id) => extended.includes(id))) {
    return 'not_for_clients';
  }
  return leaf.notAfter > authority.notAfter ? 'outlives_authority' : null;
}

/** Every name a TLS client may read as the name of a host. */
function hostNames(leaf: x509.X509Certificate): { names: string[]; hasAddress: boolean } {
  const items = leaf.getExtension(x509.SubjectAlternativeNameExtension)?.names.items ?? [];
  return {
    names: items.filter(({ type }) => type === 'dns').map(({ value }) => value),
    hasAddress: items.some(({ type }) => type === 'ip'),
  };
}

/** Stores the certificate an operator signed for a request, and sends it unless a run does that. */
export async function acceptHandSignedCertificate(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  input: { csrId: number; certificateChain: string },
): Promise<SendSignedCertificateResult | { problem: HandSignProblem }> {
  const oldWay = (): Promise<SendSignedCertificateResult> =>
    sendSignedCertificate(sql, pubsub, { ...input, repeat: true });
  const [request] = await sql<
    {
      station_id: string | null;
      certificate_type: string;
      csr: string;
      blocked: boolean;
      security_profile: number | null;
    }[]
  >`
    SELECT r.station_id, r.certificate_type, r.csr, cs.onboarding_status = 'blocked' AS blocked,
           -- A request from before v0.1.57 does not know it.
           COALESCE(r.security_profile, cs.security_profile) AS security_profile
    FROM pki_csr_requests r LEFT JOIN charging_stations cs ON cs.id = r.station_id
    WHERE r.id = ${input.csrId}
  `;
  const stationDbId = request?.station_id;
  if (stationDbId == null || request?.certificate_type !== CHARGER_CERTIFICATE_TYPE) {
    return oldWay();
  }
  // Whoever signs: a charger the CSMS signs nothing for gets nothing by hand either.
  if (request.blocked) return { problem: 'blocked' };
  if (request.security_profile === 0) return { problem: 'without_password' };
  const [pem] = certificateBlocks(input.certificateChain);
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem ?? '');
  } catch {
    // fail-open: no certificate, which the usual way answers
    return oldWay();
  }
  // Another key, the wrong order, not valid now: the usual way names it.
  if (signedChainProblem(input.certificateChain, request.csr) != null) return oldWay();
  const authorities = await sql<AuthorityRow[]>`
    SELECT id, status, certificate, chain, fingerprint, private_key_enc IS NULL AS signs_by_hand
    FROM charger_certificate_authorities
  `;
  const authority = authorities.find((row) => {
    const issuer = new X509Certificate(row.certificate);
    return certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey);
  });
  if (authority == null) {
    const byHand = authorities.some((row) => row.status === 'signing' && row.signs_by_hand);
    return byHand ? { problem: 'other_authority' } : oldWay();
  }
  if (authority.status !== 'signing') return { problem: 'other_authority' };
  const leaf = new x509.X509Certificate(certificate.raw);
  const problem = certificateProblem(leaf, new x509.X509Certificate(authority.certificate));
  if (problem != null) return { problem };

  const fleet = await getOcppFleetHealth(sql);
  const commonNames = leaf.subjectName.getField('CN');
  const { names, hasAddress } = hostNames(leaf);
  const certificateChain = chargerChain(certificate.toString(), authority);
  const stored = await sql.begin(async (tx) => {
    // As the automatic signature: one at a time per charger, and its run stays open until then.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`charger-certificate:${stationDbId}`}))`;
    const [run] = await tx<{ max_chain: number | null }[]>`
      SELECT (progress #>> '{support,maxChainLength}')::int AS max_chain
      FROM certificate_installs
      WHERE station_id = ${stationDbId} AND state NOT IN ('done', 'failed', 'cancelled')
        AND kind <> 'server_root' AND requested_at IS NOT NULL
      FOR SHARE
    `;
    const facts = await readCsrFacts(tx, stationDbId, commonNames[0], null);
    if (facts == null) return 'not_open' as const;
    if (facts.blocked) return { problem: 'blocked' as const };
    const own = { ...facts, servedHosts: allServedHosts(fleet) };
    const each = [commonNames, ...names.map((name) => [name])];
    if (hasAddress || each.some((name) => 'problem' in ownChargerName(name, own))) {
      return { problem: 'other_name' as const };
    }
    if (!everyOcppProcessTrusts(fleet.instances, authority.fingerprint)) {
      return { problem: 'not_trusted_yet' as const };
    }
    if (run?.max_chain != null && certificateChain.length > run.max_chain) {
      return { problem: 'chain_too_long' as const };
    }
    return storeSignedCertificate(tx, {
      csrId: input.csrId,
      certificateChain,
      repeat: true,
      authorityId: authority.id,
      runSends: run != null,
    }).then((result) =>
      typeof result === 'string' ? result : { ...result, runSends: run != null },
    );
  });
  if (typeof stored === 'string' || 'problem' in stored) return stored;
  if (!stored.runSends) await publishSignedCertificate(pubsub, stored);
  return 'sent';
}
