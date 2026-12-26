// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import { eq, and, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  db,
  chargeAndCreditIds,
  chargingSessions,
  createCreditCdr,
  loadCdrChains,
  lockCdrChain,
  nextCdrStep,
  ocpiCdrs,
  ocpiRoamingSessions,
  ocpiPartnerEndpoints,
  ocpiPartners,
  ocpiSyncLog,
  type CdrStep,
} from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { getOutboundToken } from '../lib/outbound-token.js';
import { OcpiClient } from '../lib/ocpi-client.js';
import { deliverCdr } from './cdr-delivery.js';
import type { CdrDelivery } from './cdr-delivery.js';
import { config } from '../lib/config.js';
import { cdrInVersion } from '../lib/cdr-version.js';
import { transformCdr } from '../transformers/cdr.transformer.js';
import { resolvePartnerVersion } from '../lib/ocpi-version.js';
import { partnerMayUse } from '../lib/partner-roles.js';
import { announceSyncLogChange, notifyRoamingCdrChanged } from '../lib/pubsub.js';
import { taxTotals } from '@evtivity/lib/price-display';
import { idleMinutesAt, ocpiCdrCost } from './session-cost-split.js';
import { cpoSessionLink, partnerToken, sessionPlace } from './cpo-sessions.js';
import type { CpoSessionLink } from './cpo-sessions.js';
import {
  renderSnapshotTariff,
  sessionPublishedTariffId,
  sessionTariffMapping,
} from './published-tariffs.js';
import { partTimes, sessionCdrParts } from './cdr-parts.js';
import { cdrChargingPeriods } from '../lib/charging-periods.js';
import type { PublishedTariff } from './published-tariffs.js';
import type { OcpiCdr, OcpiVersion } from '../types/ocpi.js';

const logger = createLogger('ocpi-cdr');

function getCountryCode(): string {
  return config.OCPI_COUNTRY_CODE;
}

function getPartyId(): string {
  return config.OCPI_PARTY_ID;
}

type ChargingSessionRow = typeof chargingSessions.$inferSelect;

/** A CDR built for a session, and the `ocpi_cdrs` row that stores it. */
export interface BuiltCdr {
  cdr: OcpiCdr;
  row: typeof ocpiCdrs.$inferInsert;
}

/**
 * Builds the OCPI CDR of a completed session for the partner whose token
 * started it. Null when the session has no start or end, or its place (site,
 * EVSE) is gone.
 *
 * Pricing model: roaming sessions ALWAYS use OUR tariff (the tariff resolved
 * at the station as if a local driver had charged there) and OUR currency.
 * The session cost is computed by the standard payment-gate / event-projection
 * pipeline; the only difference for `is_roaming = true` sessions is that the
 * payment gate skips the pre-auth, because the eMSP partner pays us via this
 * CDR and then bills its own driver however it wants. The CDR embeds the
 * tariffs it was billed with (the session's and its segments' price
 * snapshots, not the tariffs' current prices) under the OCPI ids of the
 * mappings that publish them to this partner.
 */
export async function buildSessionCdr(
  session: ChargingSessionRow,
  link: CpoSessionLink,
): Promise<BuiltCdr | null> {
  if (session.startedAt == null || session.endedAt == null) return null;
  const { partnerId } = link;

  const place = await sessionPlace(session);
  if (place == null) return null;
  const site = place.site;

  const currency = session.currency.toUpperCase();
  // The partner's token from the CPO session link written at session start.
  const token = await partnerToken(link.partnerId, link.tokenUid);

  // The negotiated version shapes the CDR the partner consumes.
  const [partner] = await db
    .select({ version: ocpiPartners.version })
    .from(ocpiPartners)
    .where(eq(ocpiPartners.id, partnerId))
    .limit(1);
  const partnerVersion = resolvePartnerVersion(partner?.version);

  // The priced parts (the session, or each tariff segment) with the prices
  // they were billed at, and the tariffs the CDR embeds for them: the price
  // snapshot of each part, published under the OCPI id of the mapping that
  // covers its tariff for this partner (directly or through its pricing
  // group). Distinct snapshots under one mapping get "<id>-2", "<id>-3".
  const parts = await sessionCdrParts(session);
  const tariffs: PublishedTariff[] = [];
  const partTariffIds: Array<string | undefined> = [];
  const byContent = new Map<string, string>();
  const perMapping = new Map<string, number>();
  for (const part of parts) {
    const mapping =
      part.tariffId != null ? await sessionTariffMapping(partnerId, part.tariffId) : null;
    if (mapping == null) {
      partTariffIds.push(undefined);
      continue;
    }
    // A pricing group published per charging kind names the kind's id (D-C).
    const baseId = await sessionPublishedTariffId(
      mapping,
      part.tariffId as string,
      session.chargingKind ?? null,
    );
    const key = `${baseId}|${JSON.stringify({ ...part.prices, id: '' })}`;
    let ocpiTariffId = byContent.get(key);
    if (ocpiTariffId == null) {
      const n = (perMapping.get(baseId) ?? 0) + 1;
      perMapping.set(baseId, n);
      ocpiTariffId = n === 1 ? baseId : `${baseId.slice(0, 32)}-${String(n)}`;
      byContent.set(key, ocpiTariffId);
      tariffs.push(
        await renderSnapshotTariff(
          {
            prices: part.prices,
            ocpiTariffId,
            currency,
            taxBasis:
              session.taxBasis === 'gross' || session.taxBasis === 'net' ? session.taxBasis : null,
            lastUpdated: session.startedAt,
          },
          partnerVersion,
        ),
      );
    }
    partTariffIds.push(ocpiTariffId);
  }

  const cdrId = crypto.randomUUID();
  // The CDR's last_updated and its row's created_at are one instant: the
  // CPO CDRs sender filters and orders on created_at.
  const issuedAt = new Date();

  // final_cost_cents includes tax: the CDR carries it as the gross and its
  // net and tax split per tax rate and dimension, from the pricing engine
  // (see session-cost-split.ts).
  const cost = ocpiCdrCost(session, partTimes(parts));
  const periods = cdrChargingPeriods(
    parts.map((part, i) => {
      const tariffId = partTariffIds[i];
      return tariffId != null ? { ...part.period, tariffId } : part.period;
    }),
  );

  const cdrInput: Parameters<typeof transformCdr>[0] = {
    session: {
      sessionId: session.id,
      // The Session id the partner knows, stored on the link.
      ocpiSessionId: link.ocpiSessionId,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      energyDeliveredWh: session.energyDeliveredWh,
      currency,
      idleMinutes: idleMinutesAt(session, session.endedAt),
    },
    cost,
    location: {
      locationId: place.locationId,
      siteName: site?.name ?? 'Unknown',
      address: site?.address ?? null,
      city: site?.city ?? null,
      postalCode: site?.postalCode ?? null,
      state: site?.state ?? null,
      country: site?.country ?? null,
      latitude: site?.latitude ?? null,
      longitude: site?.longitude ?? null,
      evseUid: place.evseUid,
      evseId: place.evseId,
      connectorId: place.connectorId,
      connectorType: place.connectorType,
      maxPowerKw: place.maxPowerKw,
    },
    countryCode: getCountryCode(),
    partyId: getPartyId(),
    cdrId,
    issuedAt,
    token,
    authMethod: link.authMethod,
    authorizationReference: link.authorizationReference,
  };
  if (periods.length > 0) cdrInput.chargingPeriods = periods;
  if (tariffs.length > 0) cdrInput.tariffs = tariffs;

  const cdr = transformCdr(cdrInput, partnerVersion);
  return {
    cdr,
    row: {
      partnerId,
      ocpiCdrId: cdrId,
      chargingSessionId: session.id,
      totalEnergy: String(cdr.total_energy),
      // ocpi_cdrs.total_cost holds the amount excluding tax, like the CDRs
      // received from partners (excl_vat in 2.2.1, before_taxes in 2.3.0).
      totalCost: String(taxTotals(cost.total).netCents / 100),
      currency: cdr.currency,
      cdrData: cdr,
      isCredit: false,
      pushStatus: 'pending',
      createdAt: issuedAt,
      updatedAt: issuedAt,
    },
  };
}

export type IssueCdrResult =
  | { status: 'created' | 'existing'; cdrId: string }
  | { status: 'not_found' | 'not_billable' | 'cost_missing' | 'not_roaming' | 'not_renderable' };

async function existingSessionCdrId(
  executor: Pick<typeof db, 'select'>,
  chargingSessionId: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ ocpiCdrId: ocpiCdrs.ocpiCdrId })
    .from(ocpiCdrs)
    .where(
      and(
        eq(ocpiCdrs.chargingSessionId, chargingSessionId),
        eq(ocpiCdrs.isCredit, false),
        isNull(ocpiCdrs.supersededAt),
      ),
    )
    .limit(1);
  return row?.ocpiCdrId ?? null;
}

/**
 * Issues the CDR of one of our CPO sessions: the only writer of our session
 * CDRs. One live CDR per session (OCPI 10.1: a sent CDR is never replaced,
 * only credited): a second call returns the CDR already stored. After an
 * operator credited every CDR of the session and reissued it (the API marks
 * them superseded), the next call issues a new CDR with a new id. The session's
 * `ocpi_roaming_sessions` row is locked while the CDR is stored, so two runs
 * (a retried job, two replicas) cannot both insert.
 *
 * Only `completed` sessions are billed. `faulted`, `failed`, and `invalid`
 * sessions are OCPI INVALID ("declared invalid and will not be billed") and
 * get no CDR; the status is read here, not trusted from the trigger. A session
 * with a tariff whose final cost is not stored yet (`cost_missing`) gets none
 * either: the Ended step stores the status before the cost, and a CDR of 0 is
 * never replaced. A session no tariff applied to is free.
 */
export async function issueSessionCdr(chargingSessionId: string): Promise<IssueCdrResult> {
  const [session] = await db
    .select()
    .from(chargingSessions)
    .where(eq(chargingSessions.id, chargingSessionId))
    .limit(1);
  if (session == null) return { status: 'not_found' };
  if (session.status !== 'completed' || session.startedAt == null || session.endedAt == null) {
    return { status: 'not_billable' };
  }
  if (session.finalCostCents == null && session.tariffId != null) {
    return { status: 'cost_missing' };
  }

  const link = await cpoSessionLink(chargingSessionId);
  if (link == null) return { status: 'not_roaming' };

  const existing = await existingSessionCdrId(db, chargingSessionId);
  if (existing != null) return { status: 'existing', cdrId: existing };

  const built = await buildSessionCdr(session, link);
  if (built == null) {
    logger.warn({ chargingSessionId }, 'CDR not generated: session place not found');
    return { status: 'not_renderable' };
  }

  const result = await db.transaction(async (tx): Promise<IssueCdrResult> => {
    await tx
      .select({ id: ocpiRoamingSessions.id })
      .from(ocpiRoamingSessions)
      .where(eq(ocpiRoamingSessions.id, link.id))
      .for('update');
    const stored = await existingSessionCdrId(tx, chargingSessionId);
    if (stored != null) return { status: 'existing', cdrId: stored };
    // The unique index on the live CDR of a session is the last guard.
    const inserted = await tx
      .insert(ocpiCdrs)
      .values(built.row)
      .onConflictDoNothing()
      .returning({ id: ocpiCdrs.id });
    if (inserted.length === 0) {
      const other = await existingSessionCdrId(tx, chargingSessionId);
      if (other == null) throw new Error(`The CDR of session ${chargingSessionId} was not stored`);
      return { status: 'existing', cdrId: other };
    }
    return { status: 'created', cdrId: built.cdr.id };
  });

  if (result.status === 'created') {
    // Tell the CSMS so the Roaming CDRs page reloads itself.
    notifyRoamingCdrChanged();
    logger.info({ cdrId: result.cdrId, chargingSessionId }, 'CDR generated');
  }
  return result;
}

export type PushCdrResult =
  | 'sent'
  | 'already_sent'
  | 'not_needed'
  | 'no_receiver'
  | 'waiting_for_original'
  | 'waiting_for_credit'
  | 'held'
  | 'running'
  | 'not_due'
  | 'failed'
  | 'not_found';

interface CdrTarget {
  url: string;
  /** The version the partner has now; a stored CDR goes out in it. */
  version: OcpiVersion;
  client: OcpiClient;
}

/**
 * Where the partner takes CDRs, or null: it has no CDRs receiver or no token,
 * or may not be sent CDRs now (`partnerMayUse`); they stay pending until it may.
 */
async function cdrTarget(partnerId: string): Promise<CdrTarget | null> {
  const [endpoint] = await db
    .select({ url: ocpiPartnerEndpoints.url })
    .from(ocpiPartnerEndpoints)
    .where(
      and(
        eq(ocpiPartnerEndpoints.partnerId, partnerId),
        eq(ocpiPartnerEndpoints.module, 'cdrs'),
        eq(ocpiPartnerEndpoints.interfaceRole, 'RECEIVER'),
      ),
    )
    .limit(1);
  if (endpoint == null) {
    logger.debug({ partnerId }, 'No CDR receiver endpoint for partner');
    return null;
  }
  const token = await getOutboundToken(partnerId);
  if (token == null) {
    logger.warn({ partnerId }, 'No outbound token for partner, cannot push CDRs');
    return null;
  }
  const [partner] = await db
    .select({
      version: ocpiPartners.version,
      countryCode: ocpiPartners.countryCode,
      partyId: ocpiPartners.partyId,
      allowPrivateNetwork: ocpiPartners.allowPrivateNetwork,
      allowRawToken: ocpiPartners.allowRawToken,
      status: ocpiPartners.status,
      approvedRoles: ocpiPartners.approvedRoles,
    })
    .from(ocpiPartners)
    .where(eq(ocpiPartners.id, partnerId))
    .limit(1);
  if (partner == null || !partnerMayUse(partner, 'cpo/cdrs')) return null;
  return {
    url: endpoint.url,
    version: resolvePartnerVersion(partner.version),
    client: new OcpiClient({
      token,
      fromCountryCode: getCountryCode(),
      fromPartyId: getPartyId(),
      toCountryCode: partner.countryCode,
      toPartyId: partner.partyId,
      allowPrivateNetwork: partner.allowPrivateNetwork,
      rawToken: partner.allowRawToken,
    }),
  };
}

type ClaimedStep =
  | { step: Exclude<CdrStep, 'send'> | 'no_receiver' | 'running' }
  /** `mayHave`: an attempt before this one may have reached the partner. */
  | { step: 'send'; mayHave: boolean; attempt: number };

/**
 * Decides about a CDR with its session's CDRs locked and stores the decision:
 * a charge and credit nobody needs end, and a CDR about to be POSTed is marked
 * as possibly at the partner first, so a crash never reads as "never sent".
 *
 * running: another request for it started less than two minutes ago and has not
 * ended (a stalled job that runs twice). One the partner cannot be sent now
 * goes back from failed to pending, so the sweep sends it once it can be: the
 * attempts of its job end here. Not at a disconnected partner: a registration
 * after this one starts without the failed CDRs of before.
 */
async function claimCdrStep(
  cdr: { id: number; ocpiCdrId: string; chargingSessionId: string },
  canSend: boolean,
): Promise<ClaimedStep> {
  return db.transaction(async (tx): Promise<ClaimedStep> => {
    const chain = await lockCdrChain(tx, cdr.chargingSessionId);
    const step = nextCdrStep(chain, cdr.ocpiCdrId);
    if ((step === 'drop' || step === 'send') && !canSend) {
      const failed = chain.find((c) => c.id === cdr.id && c.pushStatus === 'failed');
      if (failed != null && failed.heldAt == null) {
        await tx
          .update(ocpiCdrs)
          .set({ pushStatus: 'pending', updatedAt: new Date() })
          .where(
            and(
              eq(ocpiCdrs.id, cdr.id),
              sql`EXISTS (
                SELECT 1 FROM ocpi_partners p
                WHERE p.id = ${ocpiCdrs.partnerId} AND p.status IN ('connected', 'suspended'))`,
            ),
          );
      }
      return { step: 'no_receiver' };
    }
    if (step === 'drop') {
      await tx
        .update(ocpiCdrs)
        .set({ pushStatus: 'not_needed', heldAt: null, pushError: null, updatedAt: new Date() })
        .where(inArray(ocpiCdrs.id, chargeAndCreditIds(chain, cdr.ocpiCdrId)));
      return { step };
    }
    if (step !== 'send') return { step };
    const mayHave = chain.some((c) => c.id === cdr.id && c.maybeDelivered);
    const [claimed] = await tx
      .update(ocpiCdrs)
      .set({
        maybeDelivered: true,
        pushAttempts: sql`${ocpiCdrs.pushAttempts} + 1`,
        pushStartedAt: sql`now()`,
      })
      .where(
        and(
          eq(ocpiCdrs.id, cdr.id),
          or(
            isNull(ocpiCdrs.pushStartedAt),
            sql`${ocpiCdrs.pushStartedAt} < now() - ${REQUEST_LEASE_S} * interval '1 second'`,
          ),
        ),
      )
      .returning({ attempt: ocpiCdrs.pushAttempts });
    return claimed == null ? { step: 'running' } : { step, mayHave, attempt: claimed.attempt };
  });
}

/**
 * How long a request that never ended (a crash) keeps the next one off: a POST
 * and the GET after it take up to 60 s. Measured by the database's clock.
 */
const REQUEST_LEASE_S = 120;

/** The request of this attempt ended; a later one keeps its own start. */
async function endRequest(id: number, attempt: number): Promise<void> {
  await db
    .update(ocpiCdrs)
    .set({ pushStartedAt: null })
    .where(and(eq(ocpiCdrs.id, id), eq(ocpiCdrs.pushAttempts, attempt)));
}

/** Not final yet: an operator may settle a credit while its POST runs. */
const stillOpen = (id: number) =>
  and(eq(ocpiCdrs.id, id), inArray(ocpiCdrs.pushStatus, ['pending', 'failed']));

/**
 * The CDRs of the CDR's session that can go on now: after one was sent, settled
 * or dropped, the ones that waited for it; for one that waits, the ones it
 * waits for, or itself when that changed since it looked.
 */
export async function readyCdrsOfSession(cdrId: string): Promise<string[]> {
  const [cdr] = await db
    .select({ chargingSessionId: ocpiCdrs.chargingSessionId })
    .from(ocpiCdrs)
    .where(eq(ocpiCdrs.ocpiCdrId, cdrId))
    .limit(1);
  if (cdr?.chargingSessionId == null) return [];
  const chain = (await loadCdrChains([cdr.chargingSessionId])).get(cdr.chargingSessionId) ?? [];
  return chain
    .filter((c) => c.pushStatus === 'pending')
    .filter((c) => ['send', 'drop'].includes(nextCdrStep(chain, c.ocpiCdrId)))
    .map((c) => c.ocpiCdrId);
}

/**
 * Takes the next step of one CDR of ours (`nextCdrStep`): sent: POSTed now, or
 * the partner had it already; already_sent: final before, not repeated;
 * not_needed: a charge the partner never got, with its credit; no_receiver: the
 * partner has no CDRs receiver or no token, so it stays pending (the partner
 * may read it, which records nothing here); waiting_for_original: a credit of a
 * charge that may be at the partner; waiting_for_credit: a new charge after an
 * open one; held: an operator decides about it; running: another request for it
 * has not ended (retry); not_due: it failed before, and only the next attempts of
 * that push send it (`again`), or whoever sets it back to pending: the sweep
 * and an operator; failed: the POST failed or the
 * partner answered another code than 1000 (retry); not_found.
 */
export async function pushCdr(cdrId: string, again = true): Promise<PushCdrResult> {
  const [cdr] = await db.select().from(ocpiCdrs).where(eq(ocpiCdrs.ocpiCdrId, cdrId)).limit(1);
  // A CDR without a session of ours is a partner's.
  if (cdr?.chargingSessionId == null) return 'not_found';

  if (cdr.pushStatus === 'failed' && !again) return 'not_due';

  const { partnerId } = cdr;
  const target = await cdrTarget(partnerId);
  const claimed = await claimCdrStep(
    { id: cdr.id, ocpiCdrId: cdrId, chargingSessionId: cdr.chargingSessionId },
    target != null,
  );
  if (claimed.step === 'done') return 'already_sent';
  if (claimed.step === 'drop') {
    notifyRoamingCdrChanged();
    logger.info({ cdrId, partnerId }, 'CDR and its credit not needed: the partner never got it');
    return 'not_needed';
  }
  if (claimed.step !== 'send') return claimed.step;
  if (target == null) return 'no_receiver';

  let delivery: CdrDelivery;
  try {
    delivery = await deliverCdr(
      target.client,
      target.url,
      cdrInVersion(cdr.cdrData as OcpiCdr, target.version),
    );
    if (delivery.outcome === 'accepted') {
      const [stored] = await db
        .update(ocpiCdrs)
        .set({ pushStatus: 'sent', pushError: null, updatedAt: new Date() })
        .where(stillOpen(cdr.id))
        .returning({ id: ocpiCdrs.id });
      if (stored == null) {
        logger.warn({ cdrId, partnerId }, 'The partner took a CDR that was closed meanwhile');
      }
    } else {
      logger.error({ cdrId, partnerId, ...delivery }, 'Failed to push CDR');
      await db
        .update(ocpiCdrs)
        .set({
          pushStatus: 'failed',
          pushError: delivery.error.slice(0, 500),
          // Only a refusal of the first and only attempt says the partner never got it.
          ...(delivery.outcome === 'refused' && !claimed.mayHave
            ? {
                maybeDelivered: sql`CASE WHEN ${ocpiCdrs.pushAttempts} = ${claimed.attempt}
                  THEN false ELSE ${ocpiCdrs.maybeDelivered} END`,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(stillOpen(cdr.id));
    }
  } finally {
    await endRequest(cdr.id, claimed.attempt);
  }
  // Tell the CSMS so the Roaming CDRs page reloads itself.
  notifyRoamingCdrChanged();

  const accepted = delivery.outcome === 'accepted';
  await db.insert(ocpiSyncLog).values({
    partnerId,
    module: 'cdrs',
    direction: 'push',
    action: 'push_cdr',
    status: accepted ? 'completed' : 'failed',
    objectsCount: accepted ? '1' : '0',
    ...(delivery.outcome === 'accepted' ? {} : { errorMessage: delivery.error }),
  });
  announceSyncLogChange();
  return accepted ? 'sent' : 'failed';
}

/**
 * A credit CDR for one of our CDRs (OCPI 10.1.1): only total_cost is negated.
 * Stored pending push through the shared `createCreditCdr`, which the API's
 * operator credit uses too. An existing credit of the CDR is returned as is.
 */
export async function generateCreditCdr(
  originalCdrId: string,
  reason: string,
): Promise<OcpiCdr | null> {
  const result = await createCreditCdr(originalCdrId, reason);
  if (result.status !== 'created' && result.status !== 'existing') {
    logger.warn({ originalCdrId, status: result.status }, 'Credit CDR not generated');
    return null;
  }
  if (result.status === 'created') {
    // Tell the CSMS so the Roaming CDRs page reloads itself.
    notifyRoamingCdrChanged();
    logger.info({ creditCdrId: result.cdrId, originalCdrId, reason }, 'Credit CDR generated');
  }
  return result.cdrData as unknown as OcpiCdr;
}
