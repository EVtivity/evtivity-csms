// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { buildStationAuthorizeTariff, client } from '@evtivity/database';
import type { HandlerContext } from '../../server/middleware/pipeline.js';
import type { AuthorizeRequest } from '@evtivity/ocpp-protocol/generated/v2_1/types/messages/AuthorizeRequest';
import type { AuthorizeResponse } from '@evtivity/ocpp-protocol/generated/v2_1/types/messages/AuthorizeResponse';
import type { Logger } from '@evtivity/lib';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import { vehicleIdFromTypedToken } from '@evtivity/lib/vehicle-id';
import {
  applyContractCertificateVerdict,
  validateContractCertificate,
  type ContractCertificateVerdict,
} from '../../services/pki/contract-certificate-validation.js';
import { rememberPrepaidAuthorization } from '../../authorization/prepaid.js';
import type { AuthorizeTokenInput } from '../../authorization/authorize-context.js';
import { authorizeOcppVersion } from '../../authorization/authorize-context.js';
import {
  authorizeToken,
  logAuthorizeDecision,
  recordAuthorizeDecision,
} from '../../authorization/authorize-token.js';
import { groupIdTokenFor, idTokenStatusFor } from './id-token-info.js';

/**
 * OCPP 2.1 Authorize: an adapter over the shared authorize pipeline. Around
 * the decision it runs the C07 contract certificate check, remembers a prepaid
 * authorization for the TransactionEventResponse (C17), and resolves the
 * tariff the station shows.
 */
export async function handleAuthorize(ctx: HandlerContext): Promise<Record<string, unknown>> {
  const request = ctx.payload as unknown as AuthorizeRequest;
  const { idToken, type: tokenType } = request.idToken;

  ctx.logger.info({ stationId: ctx.stationId, idToken, tokenType }, 'Authorize received');

  await ctx.eventBus.publish({
    eventType: 'ocpp.Authorize',
    aggregateType: 'Driver',
    aggregateId: idToken,
    payload: { idToken, tokenType, stationId: ctx.stationId },
  });

  const input: AuthorizeTokenInput = {
    stationId: ctx.stationId,
    stationDbId: ctx.stationDbId,
    evseId: null,
    token: { value: idToken, type: tokenType },
    context: 'authorize',
    // The 1.6 Plug and Charge DataTransfer (OCA application note) runs here too.
    ocppVersion: authorizeOcppVersion(ctx.protocolVersion),
    vehicleId: vehicleIdFromTypedToken(request.idToken),
  };
  let decision = await authorizeToken(input, ctx.logger);

  // Free vend accepts any token as is: no certificate check, tariff or cache expiry.
  if (decision.source === 'free_vend') {
    logAuthorizeDecision(input, decision, ctx.logger);
    recordAuthorizeDecision(input, decision, ctx.logger);
    const fvResponse: AuthorizeResponse = { idTokenInfo: { status: 'Accepted' } };
    return fvResponse as unknown as Record<string, unknown>;
  }

  let status = idTokenStatusFor(decision);
  let groupIdToken = groupIdTokenFor(decision, idToken, tokenType);
  let certificateStatus: AuthorizeResponse['certificateStatus'] | undefined;

  // C07: a contract certificate chain (hash data or PEM chain) is checked via
  // OCSP whatever the token type, and a bad chain overrides the token status
  // (C07.FR.05, FR.13 to FR.17). An unverifiable chain fails closed.
  const hasHashData =
    request.iso15118CertificateHashData != null && request.iso15118CertificateHashData.length > 0;
  if (hasHashData || request.certificate != null) {
    let verdict: ContractCertificateVerdict;
    try {
      verdict = await validateContractCertificate(
        {
          ...(request.iso15118CertificateHashData != null
            ? { iso15118CertificateHashData: request.iso15118CertificateHashData }
            : {}),
          ...(request.certificate != null ? { certificate: request.certificate } : {}),
          // The contract certificate must name this eMAID.
          idToken: { idToken: request.idToken.idToken, type: request.idToken.type },
        },
        // The station names the OCSP responders, so their failures carry it.
        ctx.logger.child({ stationId: ctx.stationId }),
      );
    } catch (err) {
      ctx.logger.error(
        { err, stationId: ctx.stationId, idToken },
        'Contract certificate validation failed',
      );
      verdict = 'CertChainError';
    }
    const applied = applyContractCertificateVerdict(status, verdict);
    certificateStatus = applied.certificateStatus;
    if (applied.status !== status) {
      status = applied.status;
      const rejected = status === 'Expired' ? 'expired' : 'invalid';
      decision = {
        ...decision,
        status: rejected,
        outcome: rejected,
        reason: `contract_certificate_${verdict}`,
        echoGroupId: false,
      };
      groupIdToken = undefined;
    }
    ctx.logger.info(
      { stationId: ctx.stationId, idToken, tokenType, verdict, status },
      'Contract certificate validated',
    );
  }

  // Prepaid token (C17.FR.01/02): cacheExpiryDateTime = now so the station
  // does not cache it, remembered for the TransactionEventResponse. After C07:
  // a token the contract certificate check rejected is not remembered.
  // An Autocharge vehicle is not cached either, so turning Autocharge off or
  // an operator block applies to the next start.
  const prepaidExpiry =
    decision.prepaid && (status === 'Accepted' || status === 'NoCredit')
      ? rememberPrepaidAuthorization(ctx.stationId, idToken)
      : decision.source === 'vehicle' && status === 'Accepted'
        ? new Date().toISOString()
        : undefined;

  // Logged after C07 so the line names the final status.
  logAuthorizeDecision(input, decision, ctx.logger);

  let tariff: Record<string, unknown> | undefined;
  // The Authorize tariff is OCPP 2.1 only.
  if (status === 'Accepted' && tokenType !== 'NoAuthorization' && isOcpp21(ctx.protocolVersion)) {
    try {
      tariff = await resolveDriverTariff(
        decision.matchedDriverId,
        ctx.stationId,
        ctx.stationDbId,
        ctx.logger,
      );
    } catch (err) {
      ctx.logger.warn(
        { err, stationId: ctx.stationId, idToken },
        'Tariff resolution failed; authorize response omits tariff',
      );
    }
  }

  recordAuthorizeDecision(input, decision, ctx.logger);

  const response: AuthorizeResponse = {
    idTokenInfo: {
      status,
      ...(groupIdToken != null ? { groupIdToken } : {}),
      ...(prepaidExpiry != null
        ? { cacheExpiryDateTime: prepaidExpiry }
        : status === 'Accepted' && decision.expiresAt != null
          ? { cacheExpiryDateTime: decision.expiresAt.toISOString() }
          : {}),
    },
    ...(certificateStatus != null ? { certificateStatus } : {}),
  };

  const result = response as unknown as Record<string, unknown>;
  if (tariff != null) {
    result['tariff'] = tariff;
  }
  return result;
}

// The tariff the session would be priced with now (the same resolution as
// session pricing: pricing group, then the tariff whose restrictions match in
// the site's timezone), as the OCPP TariffType the station calculates the
// local cost from (I08): conditions, idle grace and reservation fee included,
// see buildStationOcppTariff.
async function resolveDriverTariff(
  driverId: string | null,
  stationId: string,
  stationDbId: string | null,
  logger: Logger,
): Promise<Record<string, unknown> | undefined> {
  let stationUuid = stationDbId;
  if (stationUuid == null) {
    const [station] = await client`
      SELECT id FROM charging_stations WHERE station_id = ${stationId} LIMIT 1
    `;
    stationUuid = (station?.id as string | undefined) ?? null;
  }
  if (stationUuid == null) return undefined;

  // Before the EVSE is known: AC and DC elements with evseKind on a station
  // with both kinds, or no tariff when it cannot take them (D-D).
  const tariff = await buildStationAuthorizeTariff(client, { stationUuid, driverUuid: driverId });
  if (tariff == null) {
    logger.debug({ stationId, driverId }, 'No tariff found for driver');
    return undefined;
  }
  return tariff as unknown as Record<string, unknown>;
}
