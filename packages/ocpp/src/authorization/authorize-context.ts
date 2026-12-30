// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Version-neutral types of the shared authorize pipeline and the one table of
 * per-context rules. The OCPP 1.6 and 2.1 handlers are adapters over
 * `authorizeToken` (authorize-token.ts): they turn the request into an
 * `AuthorizeTokenInput` and the `AuthorizeDecision` into their protocol's
 * response. Nothing here imports generated OCPP types.
 */

import type { StartRefusal } from '@evtivity/database';
import type { OcppProtocol } from '@evtivity/lib/ocpp-version';
import type { VehicleIdCapture } from '@evtivity/lib/vehicle-id';
import type { AuthorizeOutcome } from './authorize-log.js';

/** Why the token is checked: an Authorize request, a transaction start, or a later transaction event. */
export type AuthorizeContext = 'authorize' | 'tx_start' | 'tx_update';

export type AuthorizeOcppVersion = OcppProtocol;

/** The protocol a 2.x handler records for an attempt (the 1.6 Plug and Charge DataTransfer runs there too). */
export function authorizeOcppVersion(protocolVersion: string): AuthorizeOcppVersion {
  return protocolVersion === 'ocpp1.6' || protocolVersion === 'ocpp2.0.1'
    ? protocolVersion
    : 'ocpp2.1';
}

export interface AuthorizeTokenInput {
  stationId: string;
  /** Not read by the pipeline today: a seam for authorize hooks and per-station rules. */
  stationDbId: string | null;
  /** The EVSE of a start, whose tariff the money limits are asked with; null for an Authorize. */
  evseId: number | null;
  /** `type` is null for an OCPP 1.6 idTag, which has no token type. */
  token: { value: string; type: string | null };
  context: AuthorizeContext;
  ocppVersion: AuthorizeOcppVersion;
  /**
   * The transaction the message belongs to (1.6 StartTransaction, 2.1
   * TransactionEvent). Its own session, at this station, is not a concurrent
   * transaction: a resent 1.6 StartTransaction, or a 2.1 Started event whose
   * session the projection already linked to the token.
   */
  transactionId?: string | null;
  /**
   * The vehicle id the message carries (@evtivity/lib/vehicle-id): a 2.1
   * idToken of type VIN, EVCCID or MacAddress, a vehicle id in its
   * additionalInfo, or a vehicle-shaped 1.6 idTag. Logged with the attempt;
   * only a token that is itself the vehicle id (not additionalInfo) can be
   * authorized by an Autocharge vehicle.
   */
  vehicleId?: VehicleIdCapture | null;
}

export type AuthorizeStatus =
  | 'accepted'
  | 'blocked'
  | 'expired'
  | 'invalid'
  | 'no_credit'
  | 'concurrent_tx'
  | 'not_at_this_location'
  | 'not_at_this_time';

export type AuthorizeSource =
  | 'free_vend'
  | 'driver_token'
  | 'driver_id'
  | 'guest'
  | 'ocpi'
  | 'no_lookup_type'
  | 'accept_when_not_found'
  | 'issued_central'
  | 'vehicle'
  | 'no_authorization'
  | 'not_found'
  | 'db_error';

export interface AuthorizeDecision {
  status: AuthorizeStatus;
  /** The `authorize_attempts.outcome` value. */
  outcome: AuthorizeOutcome;
  /** The `authorize_attempts.reason` value. */
  reason: string | null;
  source: AuthorizeSource;
  matchedTokenId: string | null;
  matchedDriverId: string | null;
  /**
   * The Autocharge vehicle that authorized or refused the start (source
   * `vehicle`). An accepted vehicle is never cached by the station: the
   * adapters send a cache expiry of now, so turning Autocharge off or an
   * operator block takes effect at the next start.
   */
  matchedVehicleId?: string | null;
  /**
   * The matched token's expiry, set when a usable driver token matched. It
   * stays set when a later step (ConcurrentTx, prepaid) changes the status, so
   * adapters send it only for an accepted decision.
   */
  expiresAt: Date | null;
  /** True when the accepted token is prepaid (with or without credit). */
  prepaid: boolean;
  prepaidBalanceCents: number | null;
  /**
   * The matched driver charges at simulator stations only (the seeded test
   * driver): the pipeline refuses it at any other station.
   */
  driverSimulatorOnly?: boolean;
  /**
   * The fleet an accepted token's driver charges on account with, set when
   * that fleet has a credit limit, a pool spending limit or a member spending
   * limit and the context checks it (plan S8): the
   * 2.1 TransactionEvent Started response then sends the session's reserved
   * ceiling as transactionLimit.maxCost.
   */
  accountFleetId?: string;
  /**
   * The fleet of the accepted token when it is a fleet card, held by a member
   * or not: the fleet is billed on account, so the account credit step checks
   * that fleet instead of a driver's billing fleet.
   */
  fleetCardFleetId?: string;
  /**
   * The accepted token is a fleet card with a monthly spending limit: the
   * 2.1 TransactionEvent response sends the session's reserved ceiling (the
   * smaller of the fleet credit and what the card may still spend) as
   * transactionLimit.maxCost.
   */
  cardMonthlyLimited?: boolean;
  /** The money limit that refused the start, and the fleet it was asked for. */
  startRefusal?: StartRefusal & { fleetId: string };
  /** The fleet whose used up usage limit refused the token, for the notice to it. */
  usageLimitFleetId?: string;
  /**
   * The accepted card's own sessions-at-once value (`concurrent_session_limit`),
   * absent when the card has none. ConcurrentTx reads it through `sessionsAtOnce`.
   */
  cardSessionsAtOnce?: number;
  /** The 2.1 response echoes the token as groupIdToken. */
  echoGroupId: boolean;
}

/**
 * The rules of one context for one kind of token. `untyped` applies to an
 * OCPP 1.6 idTag (no token type), `typed` to an OCPP 2.1 IdToken.
 */
export interface AuthorizeContextRules {
  /** Free vend accepts any token, with or without a best-effort driver token match for the log. */
  freeVend: 'match_token' | 'no_match';
  /**
   * A failed free vend setting read: `throw` fails the message (the station
   * retries it), `check_token` logs a warning and checks the token as on a
   * site without free vend.
   */
  freeVendReadError: 'throw' | 'check_token';
  /** Token types accepted without any lookup, with the source, reason and groupIdToken echo they get. */
  noLookupTypes: ReadonlyMap<
    string,
    { source: 'no_lookup_type' | 'no_authorization'; reason: string; echoGroupId: boolean }
  >;
  /** For a token that is both blocked and expired (or rows of both kinds): which rejection wins. */
  rejectPrecedence: 'expired_first' | 'blocked_first';
  /** Typed tokens: the types accepted when no driver token matches (CSMS-issued or station-local tokens). */
  acceptWhenNotFound: ReadonlySet<string>;
  /**
   * Typed tokens: accept an unknown Central token the CSMS issued to this
   * station (RequestStartTransaction or ReserveNow idToken, see
   * issued-central-tokens.ts).
   */
  acceptIssuedCentral: boolean;
  /**
   * The drv_ driver id fallback, checked when no driver token matches: any 1.6
   * idTag, a 2.1 token of type Central (the type the CSMS sends a driver id as).
   */
  driverIdFallback: boolean;
  /** Untyped tokens: the guest session statuses accepted by the guest fallback, or no fallback. */
  guestAcceptedStatuses: ReadonlySet<string> | null;
  /** OCPI external tokens are checked (when roaming is enabled). */
  ocpi: boolean;
  /** Level of the log for a failed token lookup (the token is accepted). */
  dbErrorLogLevel: 'error' | 'warn';
  /**
   * ConcurrentTx check for an accepted driver token: every token, prepaid
   * tokens only, or none.
   */
  concurrentTx: 'every_token' | 'prepaid_only' | 'off';
  /**
   * The fleet credit limit of a driver who charges on account (plan S8), for
   * an accepted token that is not prepaid: `refuse` answers no_credit when the
   * billing fleet has no credit left (Authorize: 2.1 NoCredit, 1.6 Blocked),
   * `annotate` only marks the decision with the fleet (2.1 TransactionEvent
   * Started, whose session the payment gate stops or caps), `off` skips it.
   */
  accountCredit: 'refuse' | 'annotate' | 'off';
  /**
   * Refuse the RFID card or vehicle of a driver who has to pay and has no
   * payment method (`no_credit`: 2.x NoCredit, 1.6 Blocked). Only where the
   * station asks before the start: a transaction that runs is stopped by the
   * payment gate.
   */
  requirePaymentMethod: boolean;
}

const NO_LOOKUP_NONE: AuthorizeContextRules['noLookupTypes'] = new Map();
const NONE: ReadonlySet<never> = new Set();

const UNTYPED_BASE: Omit<
  AuthorizeContextRules,
  | 'freeVend'
  | 'freeVendReadError'
  | 'driverIdFallback'
  | 'guestAcceptedStatuses'
  | 'ocpi'
  | 'accountCredit'
> = {
  noLookupTypes: NO_LOOKUP_NONE,
  // A token that is both revoked or inactive and expired is Blocked, as in
  // 2.1: the operator's revocation is the stronger, sticky state (P5).
  rejectPrecedence: 'blocked_first',
  acceptWhenNotFound: NONE,
  acceptIssuedCentral: false,
  dbErrorLogLevel: 'error',
  concurrentTx: 'every_token',
  requirePaymentMethod: false,
};

// TransactionEvent (2.1) Started: the first event carrying the idToken.
const TYPED_TX_START: AuthorizeContextRules = {
  // A station that skips Authorize sends the token here first: free vend
  // must accept it as Authorize does.
  freeVend: 'match_token',
  freeVendReadError: 'check_token',
  noLookupTypes: NO_LOOKUP_NONE,
  rejectPrecedence: 'blocked_first',
  // Any other unknown token is Invalid: the CSMS checks the authorization
  // status of the idToken of a TransactionEvent (C12.FR.03). The CSMS issues
  // Central tokens (portal, reservation and guest starts) and DirectPayment
  // tokens (ad hoc payments, C24/C25) that are not driver tokens.
  acceptWhenNotFound: new Set([
    'Central',
    'Local',
    'DirectPayment',
    'MasterPass',
    'NoAuthorization',
  ]),
  acceptIssuedCentral: false,
  driverIdFallback: true,
  guestAcceptedStatuses: null,
  ocpi: true,
  dbErrorLogLevel: 'warn',
  // ConcurrentTx is the answer to a TransactionEvent Started (OCPP 2.1
  // AuthorizationStatusEnumType). A prepaid token's credit covers one
  // transaction at a time (C17), so a second one is refused even when the
  // station did not send Authorize (local authorization list, offline start).
  // Other tokens keep their concurrent transactions on TransactionEvent.
  concurrentTx: 'prepaid_only',
  // The handler sends an account session's reserved ceiling as maxCost, and
  // waits for the payment gate only for a driver whose billing fleet has a
  // credit limit or a pool or member spending limit (plan S8). The gate
  // stops a start without credit.
  accountCredit: 'annotate',
  requirePaymentMethod: false,
};

// TransactionEvent (2.1) Updated and Ended: the transaction is running, so
// there is no concurrent transaction to refuse and no limit to send.
const TYPED_TX_UPDATE: AuthorizeContextRules = {
  ...TYPED_TX_START,
  concurrentTx: 'off',
  accountCredit: 'off',
};

// StartTransaction (1.6). No 1.6 message checks a token in tx_update; the row
// repeats tx_start so the table is total.
const UNTYPED_TRANSACTION: AuthorizeContextRules = {
  ...UNTYPED_BASE,
  freeVend: 'no_match',
  freeVendReadError: 'throw',
  driverIdFallback: true,
  guestAcceptedStatuses: new Set(['payment_authorized', 'charging']),
  ocpi: true,
  // tx_update is not checked for credit: the MeterValues cost loop stops at
  // the ceiling.
  accountCredit: 'off',
};

// StartTransaction (1.6) without a prior Authorize (local authorization list,
// LocalPreAuthorize): this answer is the only refusal point, since 1.6 has no
// transaction limit. The payment gate stays as the backstop.
const UNTYPED_TX_START: AuthorizeContextRules = {
  ...UNTYPED_TRANSACTION,
  accountCredit: 'refuse',
};

/**
 * The authorize rules per context and token kind. The logged outcome and
 * reason values are the same in every context (`authorize-token.ts`).
 */
export const AUTHORIZE_CONTEXT_RULES: Readonly<
  Record<
    AuthorizeContext,
    Readonly<{ untyped: AuthorizeContextRules; typed: AuthorizeContextRules }>
  >
> = {
  authorize: {
    // Authorize (1.6)
    untyped: {
      ...UNTYPED_BASE,
      freeVend: 'match_token',
      freeVendReadError: 'throw',
      driverIdFallback: true,
      guestAcceptedStatuses: new Set(['payment_authorized']),
      ocpi: true,
      accountCredit: 'refuse',
      requirePaymentMethod: true,
    },
    // Authorize (2.1)
    typed: {
      freeVend: 'match_token',
      freeVendReadError: 'throw',
      noLookupTypes: new Map([
        ['MasterPass', { source: 'no_lookup_type', reason: 'no_lookup_type', echoGroupId: true }],
        [
          'DirectPayment',
          { source: 'no_lookup_type', reason: 'no_lookup_type', echoGroupId: true },
        ],
        [
          'NoAuthorization',
          { source: 'no_authorization', reason: 'no_authorization', echoGroupId: false },
        ],
      ]),
      rejectPrecedence: 'blocked_first',
      // Local needs no checking by the CSMS (IdTokenEnumStringType). An
      // unknown Central token only when the CSMS issued it to this station:
      // a station must not Authorize a Central token (C05.FR.01).
      acceptWhenNotFound: new Set(['Local']),
      acceptIssuedCentral: true,
      driverIdFallback: true,
      guestAcceptedStatuses: null,
      ocpi: true,
      dbErrorLogLevel: 'error',
      concurrentTx: 'every_token',
      accountCredit: 'refuse',
      requirePaymentMethod: true,
    },
  },
  tx_start: { untyped: UNTYPED_TX_START, typed: TYPED_TX_START },
  tx_update: { untyped: UNTYPED_TRANSACTION, typed: TYPED_TX_UPDATE },
};

export function authorizeContextRules(input: AuthorizeTokenInput): AuthorizeContextRules {
  const row = AUTHORIZE_CONTEXT_RULES[input.context];
  return input.token.type == null ? row.untyped : row.typed;
}
