// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The shared authorize pipeline. `authorizeToken` decides whether a token may
 * charge, with no side effects; `recordAuthorizeDecision` writes the decision
 * to the authorize attempts log. Steps, in order: free vend, token types
 * accepted without lookup, identity resolution (driver tokens, then the drv_
 * driver id fallback where the context has it and, for an untyped 1.6 idTag,
 * the guest session fallback), Autocharge vehicles (a token that is a vehicle
 * id), OCPI external tokens, the concurrent
 * transaction check, prepaid credit, the fleet credit limit of a driver who
 * charges on account. The per-context differences live in
 * AUTHORIZE_CONTEXT_RULES.
 */

import { isTokenBlocked, isTokenExpired, isTokenUsable } from '@evtivity/lib/token-usable';
import { eq, and, ne, or, type SQL } from 'drizzle-orm';
import { cardMayAuthorizeVehicleId } from '@evtivity/lib/vehicle-id';
import { CARD_MONTHLY_LIMIT_REASON as CARD_MONTHLY_LIMIT } from '@evtivity/lib/fleet-card';
import {
  CARD_CHARGE_SCOPE_REASON,
  USAGE_LIMIT_REASON,
  usageLimitAuthorizeStatus,
} from '@evtivity/lib/fleet-usage-limits';
import { SESSIONS_AT_ONCE_MAX, sessionsAtOnce } from '@evtivity/lib/sessions-at-once';
import { paymentContext } from '../lib/payments.js';
import { sendMissingPaymentMethodNotice } from '../server/missing-payment-method-notice.js';
import { pickStationTokenRows, stationTokenCondition } from './station-token-match.js';
import {
  client,
  db,
  loadDriverAccountCredit,
  loadFleetCardAccountCredit,
  readStartRefusal,
  readUsageLimits,
  getSessionsAtOncePerCard,
  stationStartWorthCents,
  loadCardChargePlace,
  resolveAccountBilling,
  driverTokens,
  drivers,
  evses,
  resolveOcpiTokenOwner,
  chargingSessions,
  chargingStations,
  guestSessions,
  isRoamingEnabled,
  isPgUnreachable,
  isSiteFreeVendEnabledByStation,
  findAutochargeVehicle,
  findBlockedVehicle,
  findVehicleIdOwners,
  isAutochargeEnabledForStation,
} from '@evtivity/database';
import type { OcpiTokenOwnerResult } from '@evtivity/database';
import {
  PAYMENT_SYSTEM_ACTOR,
  dispatchTooLittleLeftNotice,
  sendReachedLimitNotices,
  startPaymentProblem,
  tooLittleLeft,
} from '@evtivity/payments';
import type { MoneyLimitKind } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import { logAuthorizeAttempt, parseOcpiValidThru } from './authorize-log.js';
import { sendCardMonthlyLimitNotice } from '../server/card-limit-notice.js';
import { ALL_TEMPLATES_DIRS } from '../server/notification-dispatcher.js';
import { prepaidCredit } from './prepaid.js';
import { isIssuedCentralToken } from './issued-central-tokens.js';
import {
  authorizeContextRules,
  type AuthorizeContextRules,
  type AuthorizeDecision,
  type AuthorizeTokenInput,
} from './authorize-context.js';

const NO_MATCH = {
  matchedTokenId: null,
  matchedDriverId: null,
  expiresAt: null,
  prepaid: false,
  prepaidBalanceCents: null,
  echoGroupId: false,
} as const;

/** The authorize reason of a driver whose billing fleet has no credit left. */
export const ACCOUNT_CREDIT_LIMIT_REASON = 'account_credit_limit';

/** The authorize reason of a fleet card that reached its monthly spending limit. */
export const CARD_MONTHLY_LIMIT_REASON = CARD_MONTHLY_LIMIT;

/** The authorize reason of a fleet card no member holds while its fleet cannot bill it. */
export const FLEET_CARD_NOT_BILLABLE_REASON = 'fleet_card_not_billable';

/** The authorize reason of a driver who has to pay and has no payment method. */
export const NO_PAYMENT_METHOD_REASON = 'no_payment_method';
/** The selected payment provider cannot be used: the operator's fault, so no notice to the driver. */
export const PAYMENT_PROVIDER_UNAVAILABLE_REASON = 'provider_unavailable';

/** The authorize reason of a token whose lookup failed although the database answered. */
export const LOOKUP_FAILED_REASON = 'lookup_failed';

/** The token type logged for an untyped (1.6) idTag, as the 1.6 handlers name it in events. */
const UNTYPED_LOG_TOKEN_TYPE = 'ISO14443';

export async function authorizeToken(
  input: AuthorizeTokenInput,
  logger: Logger,
): Promise<AuthorizeDecision> {
  const rules = authorizeContextRules(input);
  const log = { stationId: input.stationId, idToken: input.token.value, context: input.context };

  if (await isFreeVend(input, rules, logger)) {
    return freeVendDecision(input, rules, logger);
  }

  const type = input.token.type;
  const noLookup = type != null ? rules.noLookupTypes.get(type) : undefined;
  if (noLookup != null) {
    return { ...NO_MATCH, status: 'accepted', outcome: 'accepted', ...noLookup };
  }

  let decision: AuthorizeDecision;
  try {
    decision =
      type == null
        ? await resolveUntyped(input, rules, logger)
        : await resolveTyped(input, type, rules, logger);
  } catch (err) {
    // Only an unreachable database accepts (fail-open): a station must not be
    // refused because of an outage. Any other failure is about this token or
    // this lookup and refuses it: PostgreSQL refusing the value must never
    // accept a card nobody issued (finding F8).
    if (!isPgUnreachable(err)) {
      logger.error(
        { err, ...log },
        'Token lookup failed for another reason than the connection; refusing the token',
      );
      return {
        ...NO_MATCH,
        status: 'invalid',
        outcome: 'db_error',
        reason: LOOKUP_FAILED_REASON,
        source: 'db_error',
      };
    }
    // The outcome db_error records the security event.
    logger[rules.dbErrorLogLevel]({ err, ...log }, 'Token lookup failed; accepting by default');
    return {
      ...NO_MATCH,
      status: 'accepted',
      outcome: 'db_error',
      reason: 'db_unreachable',
      source: 'db_error',
    };
  }

  decision = await checkSimulatorOnlyDriver(input, decision, logger);
  decision = await checkConcurrentTransaction(input, rules, decision, logger);
  decision = applyPrepaidCredit(decision);
  decision = await checkAccountCredit(input, rules, decision, logger);
  decision = await checkMoneyLimits(input, rules, decision, logger);
  decision = await checkChargeScope(input, rules, decision, logger);
  decision = await checkUsageLimitsStep(input, rules, decision, logger);
  return checkPaymentMethod(input, rules, decision, logger);
}

/** The authorize reason of a simulator test driver's card at a station that is not a simulator. */
export const SIMULATOR_ONLY_DRIVER_REASON = 'simulator_only_driver';

/**
 * A simulator test driver (`drivers.simulator_only`) charges at simulator
 * stations only: at any other station, and when the station cannot be read
 * (fail closed), its accepted card, driver id or vehicle is refused in every
 * context: 2.1 NotAtThisLocation, 1.6 Blocked. Only such a driver costs the
 * station read.
 */
async function checkSimulatorOnlyDriver(
  input: AuthorizeTokenInput,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  if (decision.status !== 'accepted' || decision.driverSimulatorOnly !== true) return decision;
  let simulator = false;
  try {
    const [station] = await db
      .select({ isSimulator: chargingStations.isSimulator })
      .from(chargingStations)
      .where(eq(chargingStations.stationId, input.stationId))
      .limit(1);
    simulator = station?.isSimulator === true;
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Station read failed; refusing the simulator test driver',
    );
  }
  if (simulator) return decision;
  return {
    ...decision,
    status: 'not_at_this_location',
    outcome: 'not_at_this_location',
    reason: SIMULATOR_ONLY_DRIVER_REASON,
    echoGroupId: false,
  };
}

/**
 * Writes the decision to the authorize attempts log. Fire-and-forget: it
 * returns at once, so the database insert never delays the response the
 * station waits for, and a failure is logged, never thrown. An untyped idTag
 * is logged as ISO14443.
 */
export function recordAuthorizeDecision(
  input: AuthorizeTokenInput,
  decision: AuthorizeDecision,
  logger: Logger,
): void {
  const tokenType = input.token.type ?? UNTYPED_LOG_TOKEN_TYPE;
  const recorded = logAuthorizeAttempt(
    {
      stationId: input.stationId,
      idToken: input.token.value,
      tokenType,
      matchedTokenId: decision.matchedTokenId,
      matchedDriverId: decision.matchedDriverId,
      outcome: decision.outcome,
      ocppVersion: input.ocppVersion,
      reason: decision.reason,
      vehicleIdValue: input.vehicleId?.value ?? null,
      vehicleIdType: input.vehicleId?.type ?? null,
      matchedVehicleId: decision.matchedVehicleId ?? null,
    },
    logger,
  ).catch((err: unknown) => {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Recording the authorize attempt failed; the decision stands',
    );
  });
  if (decision.reason === NO_PAYMENT_METHOD_REASON && decision.matchedDriverId != null) {
    // After the attempt is stored: the notice goes out for the first one only.
    const driverId = decision.matchedDriverId;
    void recorded.then((attemptId) =>
      attemptId == null
        ? undefined
        : sendMissingPaymentMethodNotice({ sql: client, logger }, driverId, {
            stationId: input.stationId,
            attemptId,
          }),
    );
  }
  if (
    decision.reason === CARD_MONTHLY_LIMIT_REASON &&
    decision.status === 'no_credit' &&
    decision.matchedTokenId != null &&
    !tooLittleLeft(decision.startRefusal)
  ) {
    // Fail-open in the background: the notice never delays the answer.
    void sendCardMonthlyLimitNotice(
      { sql: client, logger },
      decision.matchedTokenId,
      input.stationId,
    );
  }
  const limitFleetId = decision.usageLimitFleetId ?? decision.startRefusal?.fleetId;
  if (
    limitFleetId != null &&
    (decision.reason === USAGE_LIMIT_REASON || decision.reason === ACCOUNT_CREDIT_LIMIT_REASON)
  ) {
    // Also when the named limit has a little left: another one may be used up.

    void sendReachedLimitNotices(
      { sql: client, logger, templatesDirs: ALL_TEMPLATES_DIRS },
      {
        tokenId: decision.fleetCardFleetId != null ? decision.matchedTokenId : null,
        fleetId: limitFleetId,
        driverId: decision.matchedDriverId,
        cardFleetId: decision.fleetCardFleetId ?? null,
      },
    );
  }
  if (decision.startRefusal != null) {
    const { fleetId, ...refusal } = decision.startRefusal;
    void dispatchTooLittleLeftNotice(
      refusal,
      {
        tokenId: decision.matchedTokenId,
        fleetId,
        driverId: decision.matchedDriverId,
        cardFleetId: decision.fleetCardFleetId ?? null,
      },
      { templatesDirs: ALL_TEMPLATES_DIRS },
      logger,
    );
  }
}

/** The info log line that names how a decision was reached. */
export function authorizeDecisionMessage(decision: AuthorizeDecision): string {
  if (decision.source === 'free_vend') return 'Free vend site, accepting';
  if (decision.status === 'concurrent_tx') return 'Token rejected: concurrent transaction';
  if (decision.source === 'ocpi') return `OCPI external token ${decision.status}`;
  if (decision.source === 'not_found') return 'Token not found';
  if (decision.source === 'issued_central') return 'Central token the CSMS issued, accepting';
  if (decision.source === 'db_error') {
    return decision.status === 'accepted'
      ? 'Database unreachable, accepting by default'
      : 'Token lookup failed, refusing the token';
  }
  if (decision.source === 'driver_id') {
    return decision.status === 'accepted' ? 'Driver-id token accepted' : 'Driver-id token blocked';
  }
  if (decision.source === 'guest') return `Guest session token ${decision.status}`;
  if (decision.source === 'vehicle') return `Autocharge vehicle ${decision.status}`;
  if (decision.reason === SIMULATOR_ONLY_DRIVER_REASON) {
    return 'Simulator test driver refused at a station that is not a simulator';
  }
  if (decision.reason === ACCOUNT_CREDIT_LIMIT_REASON) return 'Fleet credit limit reached';
  if (decision.reason === CARD_MONTHLY_LIMIT_REASON) return 'Fleet card monthly limit reached';
  if (decision.reason === FLEET_CARD_NOT_BILLABLE_REASON) {
    return 'Fleet card refused: its fleet does not bill on account';
  }
  if (decision.reason === NO_PAYMENT_METHOD_REASON) return 'Driver without a payment method';
  if (decision.reason === PAYMENT_PROVIDER_UNAVAILABLE_REASON) {
    return 'The selected payment provider cannot be used, nobody can pay';
  }
  if (decision.status === 'no_credit') return 'Prepaid token without credit';
  if (decision.status !== 'accepted') return 'Token rejected by status';
  return 'Token accepted';
}

/** One info log line per decision, for the adapters. */
export function logAuthorizeDecision(
  input: AuthorizeTokenInput,
  decision: AuthorizeDecision,
  logger: Logger,
): void {
  logger.info(
    {
      stationId: input.stationId,
      idToken: input.token.value,
      tokenType: input.token.type,
      context: input.context,
      status: decision.status,
      source: decision.source,
      reason: decision.reason,
    },
    `${authorizeDecisionMessage(decision)} (${input.ocppVersion})`,
  );
}

async function isFreeVend(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  logger: Logger,
): Promise<boolean> {
  if (rules.freeVendReadError === 'throw') {
    return isSiteFreeVendEnabledByStation(input.stationId);
  }
  try {
    return await isSiteFreeVendEnabledByStation(input.stationId);
  } catch (err) {
    // A transaction message must not fail on a settings read: check the token.
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Free vend setting read failed; checking the token',
    );
    return false;
  }
}

async function freeVendDecision(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  logger: Logger,
): Promise<AuthorizeDecision> {
  let matchedTokenId: string | null = null;
  let matchedDriverId: string | null = null;
  if (rules.freeVend === 'match_token') {
    // Best-effort match so the attempts log links a free vend swipe to a
    // registered driver. A failure does not block the accept.
    try {
      const rows = await db
        .select({
          id: driverTokens.id,
          idToken: driverTokens.idToken,
          tokenType: driverTokens.tokenType,
          driverId: driverTokens.driverId,
        })
        .from(driverTokens)
        .where(tokenCondition(input));
      const [row] = pickStationTokenRows(rows, input.token.value).rows;
      if (row != null) {
        matchedTokenId = row.id;
        matchedDriverId = row.driverId ?? null;
      }
    } catch (err) {
      logger.warn(
        { err, stationId: input.stationId, idToken: input.token.value },
        'Free vend token match failed; accepting without a match',
      );
    }
  }
  return {
    ...NO_MATCH,
    status: 'accepted',
    outcome: 'accepted',
    reason: 'free_vend',
    source: 'free_vend',
    matchedTokenId,
    matchedDriverId,
  };
}

function tokenCondition(input: AuthorizeTokenInput): SQL {
  return stationTokenCondition(input.token.value, input.token.type);
}

const TOKEN_COLUMNS = {
  id: driverTokens.id,
  idToken: driverTokens.idToken,
  tokenType: driverTokens.tokenType,
  driverId: driverTokens.driverId,
  fleetId: driverTokens.fleetId,
  isActive: driverTokens.isActive,
  expiresAt: driverTokens.expiresAt,
  revokedAt: driverTokens.revokedAt,
  prepaidBalanceCents: driverTokens.prepaidBalanceCents,
  monthlyLimitCents: driverTokens.monthlyLimitCents,
  concurrentSessionLimit: driverTokens.concurrentSessionLimit,
  // Null for a token without a driver (left join).
  driverIsActive: drivers.isActive,
  driverSimulatorOnly: drivers.simulatorOnly,
};

interface TokenRow {
  id: string;
  idToken: string;
  tokenType: string;
  driverId: string | null;
  fleetId: string | null;
  isActive: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  prepaidBalanceCents: number | null;
  monthlyLimitCents?: number | null;
  concurrentSessionLimit?: number | null;
  driverIsActive: boolean | null;
  driverSimulatorOnly?: boolean | null;
}

/**
 * `revoked` when the token was revoked, `driver_inactive` when its driver
 * account is deactivated, else `inactive`.
 */
function blockedReason(row: TokenRow | undefined): string {
  if (row?.revokedAt != null) return 'revoked';
  if (row != null && row.isActive && row.driverIsActive === false) return 'driver_inactive';
  return 'inactive';
}

/**
 * The rejection of driver token rows none of which is usable (each is blocked,
 * expired, or both), in the context's precedence: `expired_first` expires when
 * any row is expired and else blocks the first row; `blocked_first` blocks when
 * any row is inactive or revoked and else expires.
 */
function rejectRows(
  rows: readonly TokenRow[],
  rules: AuthorizeContextRules,
  now: Date,
): AuthorizeDecision {
  const expired = rows.find((r) => isTokenExpired(r, now));
  const blocked = rows.find(isTokenBlocked);
  if (rules.rejectPrecedence === 'expired_first' ? expired != null : blocked == null) {
    return rejectedToken(expired, 'expired', 'expired_at');
  }
  const row = rules.rejectPrecedence === 'expired_first' ? rows[0] : blocked;
  return rejectedToken(row, 'blocked', blockedReason(row));
}

function acceptedToken(row: TokenRow, echoGroupId: boolean): AuthorizeDecision {
  return {
    status: 'accepted',
    outcome: 'accepted',
    reason: 'active',
    source: 'driver_token',
    matchedTokenId: row.id,
    matchedDriverId: row.driverId ?? null,
    ...(row.driverSimulatorOnly === true ? { driverSimulatorOnly: true } : {}),
    ...(row.fleetId != null ? { fleetCardFleetId: row.fleetId } : {}),
    ...(row.fleetId != null && row.monthlyLimitCents != null ? { cardMonthlyLimited: true } : {}),
    ...(row.concurrentSessionLimit != null
      ? { cardSessionsAtOnce: row.concurrentSessionLimit }
      : {}),
    expiresAt: row.expiresAt,
    prepaid: false,
    prepaidBalanceCents: row.prepaidBalanceCents ?? null,
    echoGroupId,
  };
}

function rejectedToken(
  row: TokenRow | undefined,
  status: 'blocked' | 'expired',
  reason: string,
): AuthorizeDecision {
  return {
    ...NO_MATCH,
    status,
    outcome: status,
    reason,
    source: 'driver_token',
    matchedTokenId: row?.id ?? null,
    matchedDriverId: row?.driverId ?? null,
  };
}

/** The authorize reason of a value two stored cards match only in another letter case. */
export const CARD_ID_AMBIGUOUS_REASON = 'card_id_ambiguous';

/**
 * Card ids match regardless of letter case, so two stored cards that differ
 * only in case and not in the sent spelling cannot be told apart. The value is
 * refused (fail closed): no card, driver id, guest, vehicle, OCPI or
 * accept-when-not-found fallback runs for it.
 */
function ambiguousCardValue(input: AuthorizeTokenInput, logger: Logger): AuthorizeDecision {
  logger.warn(
    { stationId: input.stationId, idToken: input.token.value, context: input.context },
    'Card id matches several cards that differ only in letter case; refusing it',
  );
  return {
    ...NO_MATCH,
    status: 'invalid',
    outcome: 'invalid',
    reason: CARD_ID_AMBIGUOUS_REASON,
    source: 'driver_token',
  };
}

/**
 * An OCPP 1.6 idTag: every driver token with this value (the same value may
 * exist with several token types), then the drv_ driver id, the guest session
 * of this station, and OCPI.
 */
async function resolveUntyped(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  logger: Logger,
): Promise<AuthorizeDecision> {
  const idTag = input.token.value;
  const matched: TokenRow[] = await db
    .select(TOKEN_COLUMNS)
    .from(driverTokens)
    .leftJoin(drivers, eq(driverTokens.driverId, drivers.id))
    .where(stationTokenCondition(idTag));
  const picked = pickStationTokenRows(matched, idTag);
  if (picked.ambiguous) return ambiguousCardValue(input, logger);
  const tokens = picked.rows;

  const cards = await countingCards(input, tokens);
  if (cards.counting.length > 0) {
    const now = new Date();
    const usable = cards.counting.find((t) => isTokenUsable(t, now));
    if (usable != null) return acceptedToken(usable, false);
    return rejectRows(cards.counting, rules, now);
  }
  if (cards.yielded) return vehicleDecides(input);

  const byDriverId = await resolveDriverId(input, rules);
  if (byDriverId != null) return byDriverId;

  // Guest session token, scoped to this station so a token issued for one
  // charger cannot be replayed at another.
  if (rules.guestAcceptedStatuses != null) {
    const [guest] = await db
      .select({ status: guestSessions.status })
      .from(guestSessions)
      .where(
        and(
          eq(guestSessions.sessionToken, idTag),
          eq(guestSessions.stationOcppId, input.stationId),
        ),
      )
      .limit(1);
    if (guest != null) {
      return rules.guestAcceptedStatuses.has(guest.status)
        ? {
            ...NO_MATCH,
            status: 'accepted',
            outcome: 'accepted',
            reason: 'guest_session',
            source: 'guest',
          }
        : {
            ...NO_MATCH,
            status: 'blocked',
            outcome: 'blocked',
            reason: `guest_${guest.status}`,
            source: 'guest',
          };
    }
  }

  const byVehicle = await resolveVehicle(input);
  if (byVehicle != null) return byVehicle;

  return notFound(input, rules, logger);
}

/** An OCPP 2.1 IdToken: the one driver token with this value and type. */
async function resolveTyped(
  input: AuthorizeTokenInput,
  type: string,
  rules: AuthorizeContextRules,
  logger: Logger,
): Promise<AuthorizeDecision> {
  const matched: TokenRow[] = await db
    .select(TOKEN_COLUMNS)
    .from(driverTokens)
    .leftJoin(drivers, eq(driverTokens.driverId, drivers.id))
    .where(stationTokenCondition(input.token.value, type));
  const picked = pickStationTokenRows(matched, input.token.value);
  if (picked.ambiguous) return ambiguousCardValue(input, logger);
  const cards = await countingCards(input, picked.rows);
  if (cards.yielded && cards.counting.length === 0) return vehicleDecides(input);
  const now = new Date();
  const token = cards.counting.find((t) => isTokenUsable(t, now)) ?? cards.counting[0];

  if (token == null) {
    const byDriverId = await resolveDriverId(input, rules);
    if (byDriverId != null) return byDriverId;
    const byVehicle = await resolveVehicle(input);
    if (byVehicle != null) return byVehicle;
    if (
      rules.acceptIssuedCentral &&
      type === DRIVER_ID_TOKEN_TYPE &&
      isIssuedCentralToken(input.stationId, input.token.value)
    ) {
      return {
        ...NO_MATCH,
        status: 'accepted',
        outcome: 'accepted',
        reason: 'issued_central',
        source: 'issued_central',
        echoGroupId: true,
      };
    }
    if (!rules.acceptWhenNotFound.has(type)) return notFound(input, rules, logger);
    return {
      ...NO_MATCH,
      status: 'accepted',
      outcome: 'accepted',
      reason: 'accept_when_not_found',
      source: 'accept_when_not_found',
      echoGroupId: true,
    };
  }

  if (!isTokenUsable(token, now)) return rejectRows([token], rules, now);
  return acceptedToken(token, true);
}

/**
 * The one precedence rule for the driver tokens a station value matched, as
 * sent or in its canonical form, for the 1.6 and the 2.1
 * paths. A matched card authorizes when usable and refuses when blocked or
 * expired, whatever spelling matched. One exception: the value is a vehicle
 * id the charger sent (a 2.1 VIN, EVCCID or MacAddress token, or a
 * vehicle-shaped 1.6 idTag; not an additionalInfo entry, which rides along
 * with the card that authorizes), a vehicle holds it, and the card belongs to
 * a driver other than that vehicle's owner. Such a card does not count
 * (`yielded`): the vehicle lookup decides with the owner's rules
 * (`vehicleDecides`), never the driver id fallback, a guest checkout,
 * accept-when-not-found or OCPI.
 */
async function countingCards(
  input: AuthorizeTokenInput,
  tokens: TokenRow[],
): Promise<{ counting: TokenRow[]; yielded: boolean }> {
  const capture = input.vehicleId;
  if (tokens.length === 0 || capture == null || capture.source === 'additional_info') {
    return { counting: tokens, yielded: false };
  }
  const owners = await findVehicleIdOwners(capture);
  const counting = tokens.filter((t) => cardMayAuthorizeVehicleId(t.driverId, owners));
  return { counting, yielded: counting.length < tokens.length };
}

/**
 * Every matched card yielded to a vehicle holding the id: the vehicle path
 * decides (accepted, blocked, Autocharge off). A vehicle with Autocharge off
 * and no block answers Invalid, as the id with no card would.
 */
async function vehicleDecides(input: AuthorizeTokenInput): Promise<AuthorizeDecision> {
  const byVehicle = await resolveVehicle(input);
  if (byVehicle != null) return byVehicle;
  return {
    ...NO_MATCH,
    status: 'invalid',
    outcome: 'invalid',
    reason: 'vehicle_autocharge_off',
    source: 'vehicle',
  };
}

/** The 2.1 token type the CSMS sends a driver id as (portal remote start). */
const DRIVER_ID_TOKEN_TYPE = 'Central';

/**
 * Portal remote start: the CSMS sends the driver id (drv_*) as the token, a
 * 1.6 idTag or a 2.1 Central token. Null when the context has no driver id
 * fallback, the token is typed but not Central, the value is not a driver id,
 * or no driver has it. A typed token echoes groupIdToken when accepted.
 */
async function resolveDriverId(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
): Promise<AuthorizeDecision | null> {
  if (!rules.driverIdFallback || !input.token.value.startsWith('drv_')) return null;
  if (input.token.type != null && input.token.type !== DRIVER_ID_TOKEN_TYPE) return null;
  const [driver] = await db
    .select({ id: drivers.id, isActive: drivers.isActive, simulatorOnly: drivers.simulatorOnly })
    .from(drivers)
    .where(eq(drivers.id, input.token.value))
    .limit(1);
  if (driver == null) return null;
  return driver.isActive
    ? {
        ...NO_MATCH,
        status: 'accepted',
        outcome: 'accepted',
        reason: 'driver_id',
        source: 'driver_id',
        matchedDriverId: driver.id,
        ...(driver.simulatorOnly ? { driverSimulatorOnly: true } : {}),
        echoGroupId: input.token.type != null,
      }
    : {
        ...NO_MATCH,
        status: 'blocked',
        outcome: 'blocked',
        reason: 'driver_inactive',
        source: 'driver_id',
        matchedDriverId: driver.id,
      };
}

/**
 * Autocharge: no driver token has the value and the token is itself a vehicle
 * id (a 2.1 idToken of type VIN, EVCCID or MacAddress, or a vehicle-shaped
 * 1.6 idTag; a vehicle id in additionalInfo only rides along with another
 * token). The vehicle with Autocharge on that holds the id authorizes the
 * start as its driver when Autocharge is on at the station's site, the
 * vehicle is not blocked and the driver is active; the later steps
 * (ConcurrentTx, the fleet credit limit) and the payment gate then apply as to
 * a card. An operator block refuses the id like a blocked token, with
 * Autocharge on or off. Null when no vehicle holds the id: the token goes on
 * to OCPI and is Invalid when nothing knows it.
 */
async function resolveVehicle(input: AuthorizeTokenInput): Promise<AuthorizeDecision | null> {
  const capture = input.vehicleId;
  if (capture == null || capture.source === 'additional_info') return null;
  const match = await findAutochargeVehicle(capture);
  if (match == null) {
    const blocked = await findBlockedVehicle(capture);
    return blocked != null
      ? vehicleDecision('blocked', 'vehicle_blocked', blocked.vehicleId, blocked.driverId)
      : null;
  }
  if (match.blocked) {
    return vehicleDecision('blocked', 'vehicle_blocked', match.vehicleId, match.driverId);
  }
  if (!(await isAutochargeEnabledForStation(input.stationId))) {
    return vehicleDecision('invalid', 'autocharge_disabled', match.vehicleId, match.driverId);
  }
  if (!match.driverIsActive) {
    return vehicleDecision('blocked', 'driver_inactive', match.vehicleId, match.driverId);
  }
  return {
    ...vehicleDecision('accepted', 'autocharge', match.vehicleId, match.driverId),
    ...(match.driverSimulatorOnly ? { driverSimulatorOnly: true } : {}),
    echoGroupId: true,
  };
}

function vehicleDecision(
  status: 'accepted' | 'blocked' | 'invalid',
  reason: string,
  vehicleId: string,
  driverId: string,
): AuthorizeDecision {
  return {
    ...NO_MATCH,
    status,
    outcome: status,
    reason,
    source: 'vehicle',
    matchedDriverId: driverId,
    matchedVehicleId: vehicleId,
  };
}

/**
 * No driver token matched: an OCPI token when the context checks them and
 * roaming is on, else Invalid. The owner is resolved per station
 * (`resolveOcpiTokenOwner`): the START_SESSION a connected partner sent for
 * this station and token, else the one connected partner holding a token
 * with this uid. A uid that several connected partners hold as a valid token
 * (uids are unique per eMSP only) and that no command names is refused, as
 * the session could not be billed to one partner. The token is permitted when
 * valid, its `whitelist` is not NEVER (NEVER requires a real-time
 * authorization request, which the CSMS does not send; a StartSession is the
 * eMSP's authorization), and any `valid_thru` is in the future. Partners that
 * are not connected (suspended, disconnected) own no token.
 */
async function notFound(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  logger: Logger,
): Promise<AuthorizeDecision> {
  const invalid: AuthorizeDecision = {
    ...NO_MATCH,
    status: 'invalid',
    outcome: 'unknown',
    reason: 'token_not_found',
    source: 'not_found',
  };
  if (!rules.ocpi || !(await isRoamingEnabled())) return invalid;

  let resolved: OcpiTokenOwnerResult | undefined;
  try {
    resolved = await resolveOcpiTokenOwner({
      stationOcppId: input.stationId,
      tokenUid: input.token.value,
    });
  } catch (err) {
    // Expected on an install whose OCPI tables do not exist: debug, not warn.
    logger.debug(
      { err, stationId: input.stationId, idToken: input.token.value },
      'OCPI external token lookup failed; treating the token as not found',
    );
  }
  if (resolved?.ambiguous === true) {
    logger.warn(
      { stationId: input.stationId, idToken: input.token.value },
      'OCPI token uid held by several connected partners; refused',
    );
    return {
      ...NO_MATCH,
      status: 'invalid',
      outcome: 'unknown',
      reason: 'ocpi_external_ambiguous',
      source: 'ocpi',
    };
  }
  const external = resolved?.owner;
  if (external == null) return invalid;

  const validThru = parseOcpiValidThru(external.tokenData);
  if (validThru != null && validThru.getTime() <= Date.now()) {
    return {
      ...NO_MATCH,
      status: 'expired',
      outcome: 'expired',
      reason: 'ocpi_external_valid_thru_expired',
      source: 'ocpi',
    };
  }
  const allowed = external.isValid && external.whitelist !== 'NEVER';
  return allowed
    ? {
        ...NO_MATCH,
        status: 'accepted',
        outcome: 'accepted',
        reason: external.authMethod === 'COMMAND' ? 'ocpi_command' : 'ocpi_external',
        source: 'ocpi',
      }
    : {
        ...NO_MATCH,
        status: 'blocked',
        outcome: 'blocked',
        reason: `ocpi_external_${external.whitelist.toLowerCase()}`,
        source: 'ocpi',
      };
}

/**
 * A driver token whose active sessions reach its sessions-at-once limit gets
 * ConcurrentTx. The limit is `sessionsAtOnce` of the card (a prepaid card 1,
 * else the card's own value, else the company setting, else 1). Only an accepted driver token is
 * checked: the other sources do not write `charging_sessions.token_id`. An
 * Autocharge vehicle is checked against the active sessions it authorized
 * itself, always at one session. The session of the message's own
 * transaction at this station is not counted, matched by the station row id
 * or, when the context has none, by the station's OCPP id. A failed lookup
 * keeps the decision.
 */
async function checkConcurrentTransaction(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  if (
    rules.concurrentTx === 'off' ||
    (rules.concurrentTx === 'prepaid_only' && decision.prepaidBalanceCents == null) ||
    decision.status !== 'accepted' ||
    (decision.matchedTokenId == null && decision.matchedVehicleId == null)
  ) {
    return decision;
  }
  try {
    // The context has no station row id when its station lookup missed:
    // resolve it here so the own transaction is still excluded.
    let ownStationDbId = input.stationDbId;
    if (input.transactionId != null && ownStationDbId == null) {
      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.stationId, input.stationId))
        .limit(1);
      ownStationDbId = station?.id ?? null;
    }
    const active = await db
      .select({ id: chargingSessions.id })
      .from(chargingSessions)
      .where(
        and(
          decision.matchedTokenId != null
            ? eq(chargingSessions.tokenId, decision.matchedTokenId)
            : and(
                eq(chargingSessions.vehicleId, decision.matchedVehicleId ?? ''),
                eq(chargingSessions.autocharge, true),
              ),
          eq(chargingSessions.status, 'active'),
          input.transactionId != null && ownStationDbId != null
            ? or(
                ne(chargingSessions.stationId, ownStationDbId),
                ne(chargingSessions.transactionId, input.transactionId),
              )
            : undefined,
        ),
      )
      .limit(SESSIONS_AT_ONCE_MAX);
    const first = active[0];
    if (first == null) return decision;
    const limit =
      decision.matchedTokenId != null
        ? await cardSessionsAtOnce(input, decision, logger)
        : AUTOCHARGE_SESSIONS;
    if (active.length < limit) return decision;
    return {
      ...decision,
      status: 'concurrent_tx',
      outcome: 'concurrent_tx',
      reason: `concurrent_session ${first.id}`,
      echoGroupId: false,
    };
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Concurrent transaction lookup failed; keeping the decision',
    );
    return decision;
  }
}

/** An Autocharge vehicle runs one session at a time; the card limit does not apply to it. */
const AUTOCHARGE_SESSIONS = 1;

/**
 * How many sessions the accepted card may run at once. The company setting is
 * read only for a postpaid card without its own value, and only once the card
 * has an active session, so a card with none costs no read. A failed read
 * counts as 1 (one session per card), never as no limit.
 */
async function cardSessionsAtOnce(
  input: AuthorizeTokenInput,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<number> {
  const card = {
    prepaid: decision.prepaidBalanceCents != null,
    limit: decision.cardSessionsAtOnce ?? null,
  };
  let companyLimit: number | null = null;
  if (!card.prepaid && card.limit == null) {
    try {
      companyLimit = await getSessionsAtOncePerCard();
    } catch (err) {
      logger.warn(
        { err, stationId: input.stationId, idToken: input.token.value },
        'Sessions at once setting read failed; counting one session per card',
      );
      companyLimit = 1;
    }
  }
  return sessionsAtOnce(card, companyLimit);
}

/**
 * Prepaid token (OCPP 2.1 C17): an accepted token with a prepaid balance is
 * marked prepaid, and becomes no_credit when the balance is not positive.
 */
function applyPrepaidCredit(decision: AuthorizeDecision): AuthorizeDecision {
  if (decision.status !== 'accepted') return decision;
  // A fleet card charges on account to its fleet, never from a balance, so the
  // fleet's billing and credit decide (checkAccountCredit).
  if (decision.fleetCardFleetId != null) return decision;
  const credit = prepaidCredit(decision.prepaidBalanceCents);
  if (credit === 'not_prepaid') return decision;
  if (credit === 'credit') return { ...decision, prepaid: true };
  return {
    ...decision,
    prepaid: true,
    status: 'no_credit',
    outcome: 'no_credit',
    reason: 'no_credit',
    echoGroupId: false,
  };
}

/**
 * Fleet credit limit: a driver who charges on account with a fleet
 * that has a credit limit. With `refuse` (Authorize, 1.6 StartTransaction)
 * an accepted token that is not prepaid becomes no_credit when the fleet's
 * credit really leaves less than a start is worth: the session fee and about
 * one kWh, running sessions at their cost so far (2.1 NoCredit, 1.6 Blocked). Otherwise, and with
 * `annotate` (2.1 TransactionEvent Started), the decision names the fleet.
 * The session of the message's own transaction is left out of the exposure
 * in the same query: the projection writes it, and the payment gate its
 * reservation, while this check runs, and a resent StartTransaction finds it
 * running. Read without the fleet row lock: nothing is reserved here; the
 * payment gate reserves the session's ceiling and stops a start without
 * credit. A failed lookup keeps the decision (logged at warn): the gate
 * checks again.
 *
 * A fleet card charges on account to its own fleet, whoever holds it: in every
 * context that checks credit it is Blocked (`fleet_card_not_billable`) while
 * Fleets is off or the fleet's account billing is off, and its fleet's credit
 * decides, never the billing fleet of the member who holds it.
 */
async function checkAccountCredit(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  const fleetCardFleetId = decision.fleetCardFleetId;
  if (
    rules.accountCredit === 'off' ||
    decision.status !== 'accepted' ||
    decision.prepaid ||
    (decision.matchedDriverId == null && fleetCardFleetId == null)
  ) {
    return decision;
  }
  try {
    const options = {
      excludeTransaction:
        input.transactionId != null
          ? { stationId: input.stationId, transactionId: input.transactionId }
          : undefined,
    };
    const credit =
      fleetCardFleetId != null
        ? await loadFleetCardAccountCredit(client, fleetCardFleetId, options)
        : await loadDriverAccountCredit(client, decision.matchedDriverId ?? '', options);
    if (credit === 'unbillable') {
      return {
        ...decision,
        status: 'blocked',
        outcome: 'blocked',
        reason: FLEET_CARD_NOT_BILLABLE_REASON,
        echoGroupId: false,
      };
    }
    if (credit == null) return decision;
    return { ...decision, accountFleetId: credit.fleetId };
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Fleet credit limit lookup failed; keeping the decision',
    );
    return decision;
  }
}

/** The refusal reason of each money limit. */
const MONEY_LIMIT_REASONS: Record<MoneyLimitKind, string> = {
  card_spend: CARD_MONTHLY_LIMIT_REASON,
  fleet_spend: USAGE_LIMIT_REASON,
  member_spend: USAGE_LIMIT_REASON,
  fleet_credit: ACCOUNT_CREDIT_LIMIT_REASON,
};

/** The EVSE a start names (1.6: its connector); null for an Authorize, which names none. */
async function evseUuidOf(stationDbId: string, evseId: number | null): Promise<string | null> {
  if (evseId == null || evseId <= 0) return null;
  const [evse] = await db
    .select({ id: evses.id })
    .from(evses)
    .where(and(eq(evses.stationId, stationDbId), eq(evses.evseId, evseId)))
    .limit(1);
  return evse?.id ?? null;
}

/**
 * The money limits of the fleet that bills the session, its member and the RFID card, in a
 * context that refuses (Authorize, 1.6 StartTransaction): without the room for a start (R5,
 * `features/fleet-billing.md`) an accepted token is refused (2.1 NoCredit, 1.6 Blocked). Priced
 * at the tariff the start would get, a fleet's RFID card no member holds at its fleet's. Read
 * without a lock; the payment gate decides under it. A failed read keeps the decision (warn).
 */
async function checkMoneyLimits(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  const { stationDbId } = input;
  const { matchedDriverId: driverId, fleetCardFleetId: cardFleetId = null } = decision;
  if (
    rules.accountCredit !== 'refuse' ||
    decision.status !== 'accepted' ||
    decision.prepaid ||
    stationDbId == null ||
    (driverId == null && cardFleetId == null)
  ) {
    return decision;
  }
  try {
    const billing = driverId != null ? await resolveAccountBilling(client, driverId) : null;
    const fleetId = cardFleetId ?? billing?.fleetId ?? null;
    if (fleetId == null) return decision;
    const worthCents = await stationStartWorthCents(
      {
        stationUuid: stationDbId,
        evseUuid: await evseUuidOf(stationDbId, input.evseId),
        driverUuid: driverId,
        fleetUuid: cardFleetId,
      },
      client,
    );
    const refusal = await readStartRefusal(client, {
      fleetId,
      driverId,
      tokenId: cardFleetId != null ? decision.matchedTokenId : null,
      worthCents,
      excludeTransaction:
        input.transactionId != null
          ? { stationId: input.stationId, transactionId: input.transactionId }
          : undefined,
    });
    if (refusal == null) return decision;
    return {
      ...decision,
      status: 'no_credit',
      outcome: 'no_credit',
      reason: MONEY_LIMIT_REASONS[refusal.kind],
      echoGroupId: false,
      startRefusal: { ...refusal, fleetId },
    };
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Money limit lookup failed; keeping the decision',
    );
    return decision;
  }
}

/**
 * A fleet card outside its charge scope at this station (the fleet's
 * stations or the card's sites only) is refused in every context that starts a session:
 * 2.1 NotAtThisLocation, 1.6 Blocked, reason card_charge_scope. The 2.1
 * Started answer refuses it too, so the station ends the transaction; the
 * payment gate stops it again. A failed read keeps the decision (warn).
 */
async function checkChargeScope(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  if (
    rules.accountCredit === 'off' ||
    decision.status !== 'accepted' ||
    decision.fleetCardFleetId == null ||
    decision.matchedTokenId == null ||
    input.stationDbId == null
  ) {
    return decision;
  }
  try {
    const place = await loadCardChargePlace(client, decision.matchedTokenId, input.stationDbId);
    if (place == null || place.allowed) return decision;
    return {
      ...decision,
      status: 'not_at_this_location',
      outcome: 'not_at_this_location',
      reason: CARD_CHARGE_SCOPE_REASON,
      echoGroupId: false,
    };
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Fleet card charge scope lookup failed; keeping the decision',
    );
    return decision;
  }
}

/**
 * The usage limits of the card, the fleet that bills the session on account
 * and its member (daily session count, sessions at once, energy, pool and
 * member spending): in a context that refuses, a reached limit answers 2.1
 * NotAtThisTime (daily count), ConcurrentTx (at once) or NoCredit (energy,
 * spending), 1.6 Blocked or ConcurrentTx, reason usage_limit. In the 2.1
 * Started context (annotate) nothing is refused: a session billed on account
 * to a fleet with a pool or member spending limit is marked (accountFleetId),
 * so the response waits for the gate and sends the session's ceiling as
 * transactionLimit.maxCost, as for a fleet credit limit. Read without a
 * lock; the payment gate checks again under the fleet row lock. A failed
 * read keeps the decision (warn).
 */
async function checkUsageLimitsStep(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  if (
    rules.accountCredit === 'off' ||
    decision.status !== 'accepted' ||
    decision.prepaid ||
    (decision.matchedTokenId == null && decision.matchedDriverId == null)
  ) {
    return decision;
  }
  try {
    const fleetId =
      decision.fleetCardFleetId ??
      (decision.matchedDriverId != null
        ? ((await resolveAccountBilling(client, decision.matchedDriverId))?.fleetId ?? null)
        : null);
    const usage = await readUsageLimits(
      client,
      {
        tokenId: decision.fleetCardFleetId != null ? decision.matchedTokenId : null,
        fleetId,
        driverId: decision.matchedDriverId,
      },
      {
        excludeTransaction:
          input.transactionId != null
            ? { stationId: input.stationId, transactionId: input.transactionId }
            : undefined,
      },
    );
    if (usage == null) return decision;
    if (rules.accountCredit === 'annotate') {
      const spending = usage.states.some(
        (s) => s.kind === 'pool_spend' || s.kind === 'member_spend',
      );
      return fleetId != null && decision.accountFleetId == null && spending
        ? { ...decision, accountFleetId: fleetId }
        : decision;
    }
    if (usage.reached == null) return decision;
    const status = usageLimitAuthorizeStatus(usage.reached.kind);
    return {
      ...decision,
      status,
      outcome: status,
      reason: USAGE_LIMIT_REASON,
      echoGroupId: false,
      ...(fleetId != null ? { usageLimitFleetId: fleetId } : {}),
    };
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Fleet usage limit lookup failed; keeping the decision',
    );
    return decision;
  }
}

/**
 * A driver who has to pay and has no payment method is refused before the
 * start: stopped after it, the car charges unpaid until the station follows
 * the stop. Asked for the driver's own RFID card or Autocharge vehicle; a
 * driver id token comes from a start the portal checked. A failed read keeps
 * the decision (warn): the payment gate decides at the start.
 */
async function checkPaymentMethod(
  input: AuthorizeTokenInput,
  rules: AuthorizeContextRules,
  decision: AuthorizeDecision,
  logger: Logger,
): Promise<AuthorizeDecision> {
  if (
    !rules.requirePaymentMethod ||
    decision.status !== 'accepted' ||
    decision.prepaid ||
    decision.fleetCardFleetId != null ||
    decision.accountFleetId != null ||
    decision.matchedDriverId == null ||
    (decision.source !== 'driver_token' && decision.source !== 'vehicle')
  ) {
    return decision;
  }
  try {
    const problem = await startPaymentProblem(
      { stationOcppId: input.stationId, driverId: decision.matchedDriverId },
      paymentContext(logger, PAYMENT_SYSTEM_ACTOR),
    );
    if (problem == null) return decision;
    return {
      ...decision,
      status: 'no_credit',
      outcome: 'no_credit',
      reason:
        problem === 'provider_unavailable'
          ? PAYMENT_PROVIDER_UNAVAILABLE_REASON
          : NO_PAYMENT_METHOD_REASON,
      echoGroupId: false,
    };
  } catch (err) {
    logger.warn(
      { err, stationId: input.stationId, idToken: input.token.value },
      'Payment method lookup failed; the payment gate decides at the start',
    );
    return decision;
  }
}
