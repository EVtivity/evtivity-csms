// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc, sql } from 'drizzle-orm';
import { pkiCaCertificates, pkiCsrRequests, stationCertificates } from '@evtivity/database';
import { defineListSort } from '../list-sort.js';

/** The sortable columns of `GET /v1/pnc/ca-certificates` (`api/routes.md`, "List sorting"). */
export const caCertificateListSort = defineListSort(
  {
    certificateType: pkiCaCertificates.certificateType,
    subject: pkiCaCertificates.subject,
    issuer: pkiCaCertificates.issuer,
    validTo: pkiCaCertificates.validTo,
    status: pkiCaCertificates.status,
    source: pkiCaCertificates.source,
  },
  {
    tieBreaker: pkiCaCertificates.id,
    defaultOrder: [desc(pkiCaCertificates.createdAt), desc(pkiCaCertificates.id)],
    worded: ['certificateType', 'status', 'source'],
  },
);

/** The sortable columns of `GET /v1/pnc/csr-requests`. */
export const csrRequestListSort = defineListSort(
  {
    certificateType: pkiCsrRequests.certificateType,
    // As the page shows it: once signed, what the station said to the certificate.
    status: sql`CASE WHEN ${pkiCsrRequests.status} = 'signed' THEN COALESCE(${pkiCsrRequests.stationStatus}, 'signed') ELSE ${pkiCsrRequests.status}::text END`,
    createdAt: pkiCsrRequests.createdAt,
    source: pkiCsrRequests.providerReference,
  },
  {
    tieBreaker: pkiCsrRequests.id,
    defaultOrder: [desc(pkiCsrRequests.createdAt), desc(pkiCsrRequests.id)],
    worded: ['certificateType', 'status'],
  },
);

/** The sortable columns of `GET /v1/pnc/station-certificates`. */
export const stationCertificateListSort = defineListSort(
  {
    certificateType: stationCertificates.certificateType,
    subject: stationCertificates.subject,
    serialNumber: stationCertificates.serialNumber,
    validFrom: stationCertificates.validFrom,
    validTo: stationCertificates.validTo,
    // As the page shows it: one the station refused or lost was revoked by nobody.
    status: sql`CASE WHEN ${stationCertificates.status} <> 'revoked' THEN ${stationCertificates.status}::text WHEN ${stationCertificates.refusedByStation} THEN 'refused' WHEN ${stationCertificates.revokedReason} = 'not_listed' THEN 'lost' ELSE 'revoked' END`,
    source: stationCertificates.source,
  },
  {
    tieBreaker: stationCertificates.id,
    defaultOrder: [desc(stationCertificates.createdAt), desc(stationCertificates.id)],
    worded: ['certificateType', 'status', 'source'],
  },
);
