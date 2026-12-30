// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, isLocalControllerEnabled, isPncEnabled } from '@evtivity/database';
import type { HandlerContext } from '../../server/middleware/pipeline.js';
import { getPkiProvider } from '../../services/pki/index.js';
import { isValidCsr, markCsrFailed, recordCsrRequest } from '../../services/pki/csr-requests.js';
import { isLcCertificateRequest, lcCsrProblem } from '../../services/pki/lc-certificate.js';
import { decideChargerCsr } from '../../services/pki/charger-auto-sign.js';
import type { RequestConnection } from '../../services/pki/charger-auto-sign.js';
import { readChargerCsr } from '../../services/pki/charger-ca.js';
import { logConnectionFailure } from '../../server/middleware/connection-log.js';
import { LC_CERTIFICATE_TYPE } from '@evtivity/lib/local-controller';

/**
 * SignCertificate (OCPP 2.1 A02, A03; the 1.6 Security Whitepaper message has
 * only `csr`, so the type defaults to ChargingStationCertificate). Every CSR
 * the CSMS accepts is recorded in pki_csr_requests with its requestId, then
 * handed to the PKI provider. A CSR that does not parse or verify is Rejected
 * (A02.FR.12): no provider can sign it. With a charger certificate authority the
 * CSMS signs a ChargingStationCertificate itself, after this answer
 * (charger-auto-sign.ts), or refuses it.
 */
export async function handleSignCertificate(ctx: HandlerContext): Promise<Record<string, unknown>> {
  const request = ctx.payload as {
    csr: string;
    certificateType?: string;
    requestId?: number;
    customData?: unknown;
  };

  if (isLcCertificateRequest(request)) return handleLcCertificateRequest(ctx, request);

  ctx.logger.info(
    { stationId: ctx.stationId, certificateType: request.certificateType },
    'SignCertificate received',
  );

  const certificateType = request.certificateType ?? 'ChargingStationCertificate';
  const requestId = request.requestId ?? null;

  // V2G certificates require PnC to be enabled; ChargingStationCertificate is for SP3/mTLS
  if (certificateType !== 'ChargingStationCertificate' && !(await isPncEnabled())) {
    ctx.logger.warn({ stationId: ctx.stationId }, 'SignCertificate rejected: PnC disabled');
    return { status: 'Rejected' };
  }

  if (!(await isValidCsr(request.csr))) {
    ctx.logger.warn(
      { stationId: ctx.stationId, certificateType },
      'SignCertificate rejected: the CSR is not a valid PKCS#10 request',
    );
    return { status: 'Rejected' };
  }

  const connection: RequestConnection = {
    securityProfile: ctx.session.securityProfile ?? 0,
    clientCertificateId: ctx.session.clientCertificate?.id ?? null,
  };
  const decision =
    certificateType === 'ChargingStationCertificate' && ctx.stationDbId != null
      ? await decideChargerCsr(client, ctx.stationDbId, request.csr, connection)
      : null;
  if (decision?.sign === false) {
    await logRefusedChargerRequest(ctx, request.csr, decision.reason);
    if (decision.answer === 'Rejected') return { status: 'Rejected' };
  }

  await ctx.eventBus.publish({
    eventType: 'ocpp.SignCertificate',
    aggregateType: 'ChargingStation',
    aggregateId: ctx.stationId,
    payload: {
      stationId: ctx.stationId,
      stationDbId: ctx.stationDbId,
      csr: request.csr,
      certificateType: request.certificateType,
      requestId,
    },
  });

  const csrId = await recordCsrRequest({
    stationDbId: ctx.stationDbId,
    csr: request.csr,
    certificateType,
    requestId,
    securityProfile: connection.securityProfile,
    ...(decision?.sign === false ? { refusal: decision.reason } : {}),
  });

  if (decision?.sign === true) {
    await ctx.eventBus.publish({
      eventType: 'certificate.ChargerRequested',
      aggregateType: 'ChargingStation',
      aggregateId: ctx.stationId,
      payload: { stationId: ctx.stationId, stationDbId: ctx.stationDbId, csrId, ...connection },
    });
    return { status: 'Accepted' };
  }

  // Attempt sync signing via provider. Only dispatch CertificateSigned when
  // the provider actually returns a signed chain.
  //
  // - Hubject (or other auto-signing provider) success: pnc.CsrSigned marks
  //   this CSR signed and dispatches CertificateSigned with its requestId.
  // - Manual and local providers: throw MANUAL_SIGNING_REQUIRED. The CSR stays
  //   pending until the operator signs it (POST /v1/pnc/csr-requests/:id/sign),
  //   which dispatches the real CertificateSigned command.
  // - Other provider errors: the CSR ends rejected with the reason. No
  //   placeholder certificate goes out; the station resends SignCertificate
  //   when no CertificateSigned arrives (A02.FR.17).
  try {
    const provider = await getPkiProvider();
    const result = await provider.signCsr(request.csr, certificateType);
    await ctx.eventBus.publish({
      eventType: 'pnc.CsrSigned',
      aggregateType: 'ChargingStation',
      aggregateId: ctx.stationId,
      payload: {
        stationId: ctx.stationId,
        stationDbId: ctx.stationDbId,
        csrId,
        requestId,
        certificateChain: result.certificateChain,
        certificateType,
        providerReference: result.providerReference,
      },
    });
  } catch (err: unknown) {
    const error = err as Error & { code?: string };
    if (error.code === 'MANUAL_SIGNING_REQUIRED') {
      ctx.logger.info(
        { stationId: ctx.stationId, certificateType, csrId },
        'CSR queued for manual signing; operator will dispatch CertificateSigned',
      );
    } else {
      ctx.logger.error(
        { err, stationId: ctx.stationId, certificateType, csrId },
        'CSR signing failed; station will retry SignCertificate',
      );
      try {
        await markCsrFailed(csrId, error.message);
      } catch (markErr) {
        // Recoverable (P9): the station still gets its answer and retries.
        ctx.logger.warn({ err: markErr, csrId }, 'Could not mark the failed CSR rejected');
      }
    }
  }

  return { status: 'Accepted' };
}

/**
 * The Security Event Log row of a charger certificate request the CSMS did not sign, counted per
 * reason and minute. A request without a run or a password is no event: it waits for the operator
 * as it always did.
 */
async function logRefusedChargerRequest(
  ctx: HandlerContext,
  csr: string,
  reason: string,
): Promise<void> {
  if (reason === 'no_open_run' || reason === 'no_credentials' || ctx.stationDbId == null) return;
  const names = readChargerCsr(csr)
    .commonNames.slice(0, 3)
    .map((name) => name.slice(0, 64));
  ctx.logger.warn({ stationId: ctx.stationId, reason, names }, 'Charger certificate not signed');
  await logConnectionFailure(
    client,
    ctx.stationDbId,
    'certificate_request_refused',
    null,
    { reason, names },
    ctx.logger,
  );
}

/**
 * An LCCertificate request ([LC-WP] 3.4, plan 8.3). Signed only on a Local
 * Controller's own connection, only while it reports the othercertificate
 * customization enabled, and only for its registered DNS name (LC.019). It
 * never goes to a PKI provider: the operator CA signs it, or without one the
 * operator signs it on the controller page and the API checks the signed
 * certificate before CertificateSigned goes out. Any other
 * connection's request is refused and logged as a security event (I10).
 * With an operator CA stored, the CSMS signs it at once (lc-auto-sign.ts).
 */
async function handleLcCertificateRequest(
  ctx: HandlerContext,
  request: { csr: string; requestId?: number },
): Promise<Record<string, unknown>> {
  const refuse = async (reason: string): Promise<Record<string, unknown>> => {
    ctx.logger.warn({ stationId: ctx.stationId, reason }, 'LCCertificate request refused');
    if (ctx.stationDbId != null) {
      try {
        await client`
          INSERT INTO connection_logs (station_id, event, metadata)
          VALUES (${ctx.stationDbId}, 'lc_certificate_refused', ${client.json({ reason })})
        `;
      } catch (err) {
        // fail-open: the request is refused either way
        ctx.logger.warn({ err, stationId: ctx.stationId }, 'LCCertificate refusal not logged');
      }
    }
    return { status: 'Rejected' };
  };
  if (ctx.stationDbId == null) return refuse('Unknown connection');
  if (!(await isLocalControllerEnabled())) return refuse('Local controllers are turned off');
  const [controller] = await client<{ dns_name: string; other_certificate_enabled: boolean }[]>`
    SELECT lc.dns_name, lc.other_certificate_enabled
    FROM charging_stations cs
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.id = ${ctx.stationDbId} AND cs.kind = 'local_controller'
  `;
  if (controller == null) return refuse('Not a Local Controller connection');
  if (!controller.other_certificate_enabled) {
    return refuse('The othercertificate customization is not reported enabled');
  }
  if (!(await isValidCsr(request.csr))) return refuse('The CSR is not a valid PKCS#10 request');
  const problem = lcCsrProblem(request.csr, controller.dns_name);
  if (problem != null) return refuse(problem);
  const csrId = await recordCsrRequest({
    stationDbId: ctx.stationDbId,
    csr: request.csr,
    certificateType: LC_CERTIFICATE_TYPE,
    requestId: request.requestId ?? null,
  });
  ctx.logger.info({ stationId: ctx.stationId, csrId }, 'LCCertificate CSR queued');
  // Signed after this answer goes out, by the operator CA when one is stored.
  await ctx.eventBus.publish({
    eventType: 'localController.CertificateRequested',
    aggregateType: 'ChargingStation',
    aggregateId: ctx.stationId,
    payload: { stationId: ctx.stationId, stationDbId: ctx.stationDbId, csrId },
  });
  return { status: 'Accepted' };
}
