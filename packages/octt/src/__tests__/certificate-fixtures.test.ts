// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The operator of TC_A_11 and TC_A_14 signs by hand with an authority of their own. What the CSMS
// takes from them is decided by the CSMS itself (`acceptHandSignedCertificate`).

import type postgres from 'postgres';
import { describe, expect, it, vi } from 'vitest';

// The configuration of the OCPP server, which its package reads when it loads.
vi.hoisted(() => {
  process.env['OCPP_PORT'] ??= '7103';
  process.env['SETTINGS_ENCRYPTION_KEY'] ??= 'a'.repeat(64);
});

import { acceptHandSignedCertificate } from '@evtivity/ocpp';
import type { PubSubClient } from '@evtivity/lib';
import { OCTT_CSR, OCTT_SIGNED_CERTIFICATE_CHAIN } from '../certificate-fixtures.js';
import { TC_A_11_CSMS } from '../tests/v2_1/csms/A-security/TC_A_11_CSMS.js';
import { TC_A_14_CSMS } from '../tests/v2_1/csms/A-security/TC_A_14_CSMS.js';

/** A database with the request of the test station, and no authority of the CSMS. */
function database(securityProfile: number): postgres.Sql {
  const sql = (parts: TemplateStringsArray): Promise<unknown[]> => {
    const text = parts.join('?');
    const request = {
      station_id: 'sta_1',
      ocpp_station_id: 'OCTT-1',
      certificate_type: 'ChargingStationCertificate',
      csr: OCTT_CSR,
      blocked: false,
      security_profile: securityProfile,
      request_id: 7,
    };
    if (text.includes('FROM pki_csr_requests')) return Promise.resolve([request]);
    return Promise.resolve(text.includes('INSERT INTO station_certificates') ? [{ id: 1 }] : []);
  };
  return Object.assign(sql, {
    begin: (work: (tx: unknown) => unknown) => work(sql),
  }) as unknown as postgres.Sql;
}

async function sign(securityProfile: number) {
  const publish = vi.fn((_channel: string, _message: string) => Promise.resolve());
  const result = await acceptHandSignedCertificate(
    database(securityProfile),
    { publish } as unknown as PubSubClient,
    { csrId: 1, certificateChain: OCTT_SIGNED_CERTIFICATE_CHAIN },
  );
  return { result, publish };
}

describe('the certificate signed by hand in the conformance tests', () => {
  it.each([TC_A_11_CSMS, TC_A_14_CSMS])('is taken for the station of $id', async (testCase) => {
    const profile = testCase.provision?.securityProfile ?? 0;
    expect(testCase.provision?.password).toBeTruthy();
    const { result, publish } = await sign(profile);
    expect(result).toBe('sent');
    expect(publish.mock.calls[0]?.[1]).toContain('CertificateSigned');
  });

  it('is refused for a station without a password', async () => {
    const { result, publish } = await sign(0);
    expect(result).toEqual({ problem: 'without_password' });
    expect(publish).not.toHaveBeenCalled();
  });
});
