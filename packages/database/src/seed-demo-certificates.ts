// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Charger certificates of the demo, one or two in every status of the Certificates page: Valid,
// Expiring Soon, Renewal Failed and Expired (No Certificate has every other demo station). They go
// on offline security profile 3 demo stations with a disabled simulator, so no renewal runs and no
// test picks them.
//
// Their authority is a demo one whose private key was thrown away when it was made: it signs
// nothing, and nobody can sign in with a certificate of it. It is trusted, not signing, so an
// operator creates the real one on the settings page as on any install.

import type postgres from 'postgres';

export const DEMO_CHARGER_AUTHORITY_ID = 'cca_demoauthor01';

const AUTHORITY = {
  certificate: `-----BEGIN CERTIFICATE-----
MIIB6zCCAZKgAwIBAgIUESeHBVM0DJeygWHGoq+Vp3AXiCAwCgYIKoZIzj0EAwIw
QjEoMCYGA1UEAwwfRVZ0aXZpdHkgRGVtbyBDaGFyZ2VyIEF1dGhvcml0eTEWMBQG
A1UECgwNRVZ0aXZpdHkgRGVtbzAeFw0yNjEyMjUwOTA2MTBaFw0zNjEyMjIwOTA2
MTBaMEIxKDAmBgNVBAMMH0VWdGl2aXR5IERlbW8gQ2hhcmdlciBBdXRob3JpdHkx
FjAUBgNVBAoMDUVWdGl2aXR5IERlbW8wWTATBgcqhkjOPQIBBggqhkjOPQMBBwNC
AAQZDG2vjbpGFw5KaWq0UTfX/ODdA9q9R+6yGWvo9vklyjXeWvszWLHOZBraPY0Z
ui1vGU+nCm6+Jl21BlmYEthdo2YwZDAdBgNVHQ4EFgQUBnJ9hXStFbaaY8+unchB
hdv8g8MwHwYDVR0jBBgwFoAUBnJ9hXStFbaaY8+unchBhdv8g8MwEgYDVR0TAQH/
BAgwBgEB/wIBADAOBgNVHQ8BAf8EBAMCAQYwCgYIKoZIzj0EAwIDRwAwRAIgSlc5
t1sTLz/OP3pFNvGKdrPJad3OL+m+YfCP2HYcRfUCIFPM1eH3xtyRKM3T+a05jWlS
D8OOGN4Do3hCeMPGrCLr
-----END CERTIFICATE-----
`,
  fingerprint:
    '3C:DC:93:92:4A:C8:6F:EE:78:4D:8D:C5:28:F9:E3:16:23:82:1A:72:CC:B4:86:80:45:F2:78:2B:8F:14:1A:FB',
  subject: 'CN=EVtivity Demo Charger Authority\nO=EVtivity Demo',
  serialNumber: '1127870553340C97B28161C6A2AF95A770178820',
  validFrom: '2026-12-25T09:06:10Z',
  validTo: '2036-12-22T09:06:10Z',
};

/** The station, and the days its certificate has left at the first seed. */
export const DEMO_CERTIFICATES = [
  // Valid
  { stationId: 'CS-0963', daysLeft: 310 },
  { stationId: 'CS-0964', daysLeft: 190 },
  // Expiring Soon: its renewal is due
  { stationId: 'CS-0965', daysLeft: 52 },
  // Renewal Failed: less than 30 days without a new one, because the station is offline
  { stationId: 'CS-0966', daysLeft: 24 },
  { stationId: 'CS-0967', daysLeft: 11 },
  // Expired: Allow Expired Certificate brings it back
  { stationId: 'CS-0968', daysLeft: -3 },
] as const;

/** Returns how many certificates it added; a rerun adds none. */
export async function seedDemoCertificates(sql: postgres.Sql, now: Date): Promise<number> {
  await sql`
    INSERT INTO charger_certificate_authorities
      (id, status, source, organization_name, certificate, fingerprint, subject, serial_number,
       valid_from, valid_to)
    VALUES (${DEMO_CHARGER_AUTHORITY_ID}, 'trusted', 'generated', 'EVtivity Demo',
            ${AUTHORITY.certificate}, ${AUTHORITY.fingerprint}, ${AUTHORITY.subject},
            ${AUTHORITY.serialNumber}, ${AUTHORITY.validFrom}, ${AUTHORITY.validTo})
    ON CONFLICT DO NOTHING
  `;
  let added = 0;
  for (const [i, { stationId, daysLeft }] of DEMO_CERTIFICATES.entries()) {
    const day = (days: number): Date => new Date(now.getTime() + days * 86_400_000);
    const from = day(daysLeft - 365);
    const rows = await sql`
      INSERT INTO station_certificates
        (station_id, certificate_type, certificate, serial_number, issuer, subject, valid_from,
         valid_to, source, status, authority_id, fingerprint, created_at,
         confirmed_at, last_used_at, renew_after)
      SELECT cs.id, 'ChargingStationCertificate', ${AUTHORITY.certificate},
             ${`DEMO-CERT-${String(i + 1)}`}, ${AUTHORITY.subject},
             ${`CN=${stationId}\nO=EVtivity Demo`}, ${from}, ${day(daysLeft)}, 'charger_authority',
             ${daysLeft < 0 ? 'expired' : 'active'}, ${DEMO_CHARGER_AUTHORITY_ID},
             ${AUTHORITY.fingerprint}, ${from}, ${from},
             ${day(Math.min(daysLeft, 0) - 1)}, ${day(daysLeft - 60 - 5 * i)}
      FROM charging_stations cs
      -- Nothing for a station an operator changed or brought online.
      WHERE cs.station_id = ${stationId} AND cs.is_simulator AND cs.security_profile = 3
        AND NOT cs.is_online AND cs.local_controller_id IS NULL
        AND EXISTS (SELECT 1 FROM charger_certificate_authorities a
                    WHERE a.id = ${DEMO_CHARGER_AUTHORITY_ID} AND a.status <> 'removed')
        AND NOT EXISTS (SELECT 1 FROM station_certificates sc
                        WHERE sc.station_id = cs.id AND sc.authority_id IS NOT NULL)
    `;
    added += rows.count;
  }
  return added;
}
