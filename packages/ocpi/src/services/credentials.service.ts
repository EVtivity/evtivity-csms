// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { approvedRolesAfterHandshake, declaredRolesOf } from '../lib/partner-roles.js';
import { randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import {
  db,
  ocpiPartners,
  ocpiPartnerEndpoints,
  ocpiCredentialsTokens,
  ocpiPartnerAuditLog,
  endsRunningRegistration,
  registrationRefusal,
  insertAudits,
} from '@evtivity/database';
import type { RegistrationRefusal } from '@evtivity/database';
import { and, eq, ne } from 'drizzle-orm';
import { createLogger, encryptString, decryptString } from '@evtivity/lib';
import { webAddressHost } from '@evtivity/lib/recipient-address';
import { OcpiClient } from '../lib/ocpi-client.js';
import { RegistrationFailure } from '../lib/registration-failure.js';
import { OcpiStatusCode } from '../lib/ocpi-response.js';
import { config } from '../lib/config.js';
import type {
  OcpiBusinessDetails,
  OcpiCredentials,
  OcpiVersionDetail,
  OcpiVersionInfo,
  OcpiVersion,
} from '../types/ocpi.js';

const logger = createLogger('ocpi-credentials');

const MAX_WEB_ADDRESS_LENGTH = 2048;

function getEncryptionKey(): string {
  return config.SETTINGS_ENCRYPTION_KEY;
}

function generateToken(): string {
  return randomBytes(32).toString('hex');
}

function getBaseUrl(): string {
  return config.OCPI_BASE_URL;
}

function getOurCountryCode(): string {
  return config.OCPI_COUNTRY_CODE;
}

function getOurPartyId(): string {
  return config.OCPI_PARTY_ID;
}

function getOurBusinessName(): string {
  return config.OCPI_BUSINESS_NAME;
}

/**
 * The audit view of a partner: what the handshake changes, never a token
 * (the credentials token, the registration token or their ciphertext).
 */
interface PartnerAuditView {
  name?: string;
  status?: string;
  version?: string | null;
  versionUrl?: string | null;
  roles?: unknown;
  approvedRoles?: string[];
  endpointCount?: number;
}

/**
 * Declared roles the operator did not approve stay unapproved: logged and
 * audited once per handshake, for the operator to approve or ignore.
 */
async function auditHeldRoles(
  partnerId: string,
  roles: { approved: string[]; held: string[] },
  tx: ServiceTx,
): Promise<void> {
  if (roles.held.length === 0) return;
  logger.warn(
    { partnerId, approvedRoles: roles.approved, heldRoles: roles.held },
    'OCPI partner declared roles the operator has not approved',
  );
  await insertAudits(tx, { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' }, [
    {
      entityId: partnerId,
      entityIdSnapshot: partnerId,
      action: 'updated',
      actor: 'system',
      actorLabel: 'ocpi-credentials',
      before: { approvedRoles: roles.approved },
      after: { approvedRoles: roles.approved },
      facts: { heldRoles: roles.held },
      notes: `Declared roles not approved by the operator, held: ${roles.held.join(', ')}`,
    },
  ]);
}

/**
 * The `ocpi_partner` audit row of a handshake the partner (or the OCPI
 * server for an operator's outbound registration) carried out: actor
 * `system`, label `ocpi-credentials`. Stored with the handshake or not at all.
 */
async function auditPartnerHandshake(
  partnerId: string,
  action: 'registered' | 'updated' | 'disconnected',
  before: PartnerAuditView | null,
  after: PartnerAuditView,
  notes: string,
  tx: ServiceTx,
): Promise<void> {
  await insertAudits(tx, { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' }, [
    {
      entityId: partnerId,
      entityIdSnapshot: partnerId,
      action,
      actor: 'system',
      actorLabel: 'ocpi-credentials',
      before,
      after,
      notes,
    },
  ]);
}

export function buildOurCredentials(token: string): OcpiCredentials {
  const businessDetails: OcpiBusinessDetails = { name: getOurBusinessName() };
  const website = config.OCPI_WEBSITE;
  if (website != null) {
    businessDetails.website = website;
  }

  return {
    token,
    url: `${getBaseUrl()}/ocpi/versions`,
    roles: [
      {
        role: 'CPO',
        business_details: businessDetails,
        party_id: getOurPartyId(),
        country_code: getOurCountryCode(),
      },
      {
        role: 'EMSP',
        business_details: businessDetails,
        party_id: getOurPartyId(),
        country_code: getOurCountryCode(),
      },
    ],
  };
}

type ServiceTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type ServiceDb = Pick<typeof db, 'insert' | 'update' | 'delete' | 'select'>;

/** A refused handshake: the HTTP status, the OCPI status and a fixed message. */
export class CredentialsError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly ocpiStatus: OcpiStatusCode,
    message: string,
  ) {
    super(message);
    this.name = 'CredentialsError';
  }
}

/**
 * A registration the operator stopped, by its code: the partner page words it
 * (`registrationReason`).
 */
export const REGISTRATION_STOPPED = 'PARTNER_CHANGED_DURING_REGISTRATION';

/**
 * The database refused the result of an outbound registration. The sync log
 * shows this code, never the database error: that holds the statement and its
 * values.
 */
export const REGISTRATION_NOT_STORED = 'PARTNER_REGISTRATION_NOT_STORED';

/** The answer to a partner whose registration is refused (`registrationRefusal`). */
function refusedRegistration(refusal: RegistrationRefusal): CredentialsError {
  switch (refusal) {
    case 'not_found':
      return new CredentialsError(401, OcpiStatusCode.CLIENT_ERROR, 'Invalid token');
    case 'connected':
      return new CredentialsError(
        405,
        OcpiStatusCode.CLIENT_ERROR,
        'Already registered. Use PUT to update credentials.',
      );
    case 'suspended':
      return new CredentialsError(405, OcpiStatusCode.CLIENT_ERROR, 'Partner is suspended');
    case 'changed':
      return new CredentialsError(
        409,
        OcpiStatusCode.CLIENT_ERROR,
        'The operator changed this partner during the registration',
      );
  }
}

/**
 * The partner's outbound requests failed during the handshake. Logged with
 * the cause; the partner gets a fixed message (OCPI 3001), never the cause.
 */
function unableToUseClientApi(err: unknown): never {
  if (err instanceof CredentialsError) throw err;
  logger.warn({ err }, 'OCPI handshake: request to the partner failed');
  throw new CredentialsError(
    400,
    OcpiStatusCode.SERVER_UNABLE_TO_USE_API,
    "Unable to use the client's API",
  );
}

/** A credentials token we issue to a partner (it calls us with it). */
export async function generateAndStoreToken(
  partnerId: string,
  direction: 'issued' | 'received',
  database: ServiceDb = db,
): Promise<string> {
  const token = generateToken();
  const tokenHash = await argon2.hash(token);
  const tokenPrefix = token.slice(0, 8);

  await database.insert(ocpiCredentialsTokens).values({
    partnerId,
    tokenHash,
    tokenPrefix,
    direction,
    kind: 'credentials',
    isActive: true,
  });

  return token;
}

async function deactivateTokens(
  partnerId: string,
  direction: 'issued' | 'received',
  database: ServiceDb = db,
): Promise<void> {
  await database
    .update(ocpiCredentialsTokens)
    .set({ isActive: false })
    .where(
      and(
        eq(ocpiCredentialsTokens.partnerId, partnerId),
        eq(ocpiCredentialsTokens.direction, direction),
        eq(ocpiCredentialsTokens.isActive, true),
      ),
    );
}

/** Stores the token the partner gave us for our calls to it. */
async function storeReceivedToken(
  partnerId: string,
  token: string,
  database: ServiceDb,
): Promise<void> {
  await deactivateTokens(partnerId, 'received', database);
  const encKey = getEncryptionKey();
  await database.insert(ocpiCredentialsTokens).values({
    partnerId,
    tokenHash: await argon2.hash(token),
    tokenPrefix: token.slice(0, 8),
    direction: 'received',
    kind: 'credentials',
    isActive: true,
    outboundTokenEnc: encKey !== '' ? encryptString(token, encKey) : null,
  });
}

async function replaceEndpoints(
  partnerId: string,
  endpoints: OcpiVersionDetail['endpoints'],
  database: ServiceDb,
): Promise<void> {
  await database.delete(ocpiPartnerEndpoints).where(eq(ocpiPartnerEndpoints.partnerId, partnerId));
  if (endpoints.length > 0) {
    // A partner that lists a module twice for one role: the first one counts.
    await database
      .insert(ocpiPartnerEndpoints)
      .values(
        endpoints.map((ep) => ({
          partnerId,
          module: ep.identifier,
          interfaceRole: ep.role,
          url: ep.url,
        })),
      )
      .onConflictDoNothing();
  }
}

/**
 * Every role of the credentials must name the partner the token is bound to:
 * a registration token issued for NL/ABC cannot register (or claim roles
 * for) another party.
 */
function assertRolesMatchPartner(
  credentials: OcpiCredentials,
  partner: { countryCode: string; partyId: string },
): void {
  const mismatch = credentials.roles.some(
    (r) => r.country_code !== partner.countryCode || r.party_id !== partner.partyId,
  );
  if (mismatch) {
    throw new CredentialsError(
      400,
      OcpiStatusCode.CLIENT_INVALID_PARAMS,
      'The credentials roles do not match the registered party',
    );
  }
}

/** http or https, at most 2048 characters: the rule for a partner's versions URL too. */
function isPartnerWebAddress(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > MAX_WEB_ADDRESS_LENGTH) return false;
  const protocol = URL.parse(value)?.protocol;
  return protocol === 'http:' || protocol === 'https:';
}

/** Whether an endpoint names its module and which side of it the partner serves (OCPI 6.2.3). */
function hasModuleAndRole(endpoint: { identifier?: unknown; role?: unknown }): boolean {
  const { identifier, role } = endpoint;
  return (
    typeof identifier === 'string' &&
    identifier.length > 0 &&
    identifier.length <= 50 &&
    (role === 'SENDER' || role === 'RECEIVER')
  );
}

async function fetchPartnerEndpoints(
  versionsUrl: string,
  token: string,
  preferredVersion: OcpiVersion,
  allowPrivateNetwork: boolean,
  rawToken: boolean,
): Promise<{ version: OcpiVersion; endpoints: OcpiVersionDetail['endpoints'] }> {
  const client = new OcpiClient({
    token,
    fromCountryCode: getOurCountryCode(),
    fromPartyId: getOurPartyId(),
    toCountryCode: '',
    toPartyId: '',
    allowPrivateNetwork,
    rawToken,
  });

  const versionsResponse = await client.get<OcpiVersionInfo[]>(versionsUrl);
  // An OCPI client error to a plain GET: the partner does not take the token.
  if (versionsResponse.status_code >= OcpiStatusCode.CLIENT_ERROR) {
    throw new RegistrationFailure(
      versionsResponse.status_code < OcpiStatusCode.SERVER_ERROR
        ? 'PARTNER_REFUSED_TOKEN'
        : 'PARTNER_ANSWERED_WITH_ERROR',
      `Partner answered its versions with ${String(versionsResponse.status_code)}`,
    );
  }
  const versions = versionsResponse.data;
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new RegistrationFailure('PARTNER_ANSWER_UNUSABLE', 'Partner returned no versions');
  }

  // Prefer the requested version, fall back to any supported version
  const supportedVersions = ['2.3.0', '2.2.1'] as const;
  let selectedVersion: OcpiVersionInfo | undefined;

  const preferred = versions.find((v) => v.version === preferredVersion);
  if (preferred != null) {
    selectedVersion = preferred;
  } else {
    for (const sv of supportedVersions) {
      const found = versions.find((v) => v.version === sv);
      if (found != null) {
        selectedVersion = found;
        break;
      }
    }
  }

  if (selectedVersion == null) {
    throw new RegistrationFailure('PARTNER_NO_COMMON_VERSION', 'No compatible OCPI version found');
  }

  const detailResponse = await client.get<OcpiVersionDetail>(selectedVersion.url);
  const detail = detailResponse.data as OcpiVersionDetail | null;
  if (detail == null || !Array.isArray(detail.endpoints)) {
    throw new RegistrationFailure(
      'PARTNER_ANSWER_UNUSABLE',
      'Partner returned invalid version detail',
    );
  }

  // Every push, pull and CDR goes to these addresses later.
  if (!detail.endpoints.every((e) => isPartnerWebAddress((e as { url?: unknown } | null)?.url))) {
    throw new RegistrationFailure(
      'PARTNER_ANSWER_UNUSABLE',
      'Partner returned an endpoint without a usable web address',
    );
  }
  if (!detail.endpoints.every(hasModuleAndRole)) {
    throw new RegistrationFailure(
      'PARTNER_ANSWER_UNUSABLE',
      'Partner returned an endpoint without a usable module or role',
    );
  }

  return {
    version: selectedVersion.version,
    endpoints: detail.endpoints,
  };
}

interface AuthenticatedToken {
  tokenId: number;
  partnerId: string;
}

/**
 * POST credentials (OCPI 2.3.0 7.2.2) with a registration token. The token
 * is bound to the partner the operator created; every role must carry that
 * partner's country code and party id. The partner's versions and endpoints
 * are read first (outside any transaction); the token claim, the partner,
 * its endpoints and tokens, and the audit row then commit together, so a
 * failed registration leaves the registration token usable.
 */
export async function handleRegistration(
  credentials: OcpiCredentials,
  auth: AuthenticatedToken,
  preferredVersion: OcpiVersion = '2.2.1',
): Promise<OcpiCredentials> {
  logger.info(
    { partnerId: auth.partnerId, host: webAddressHost(credentials.url) },
    'Processing registration',
  );

  const [partner] = await db
    .select()
    .from(ocpiPartners)
    .where(eq(ocpiPartners.id, auth.partnerId))
    .limit(1);
  const refusal = registrationRefusal(partner, null);
  if (partner == null || refusal != null) throw refusedRegistration(refusal ?? 'not_found');
  assertRolesMatchPartner(credentials, partner);

  let fetched: { version: OcpiVersion; endpoints: OcpiVersionDetail['endpoints'] };
  try {
    fetched = await fetchPartnerEndpoints(
      credentials.url,
      credentials.token,
      preferredVersion,
      partner.allowPrivateNetwork,
      partner.allowRawToken,
    );
  } catch (err) {
    unableToUseClientApi(err);
  }
  const { version, endpoints } = fetched;
  const name = credentials.roles[0]?.business_details.name ?? partner.name;

  const newToken = await db.transaction(async (tx) => {
    // The partner row first, as every change of a partner and its tokens
    // locks it, then the token.
    const [locked] = await tx
      .select({
        status: ocpiPartners.status,
        registrationEpoch: ocpiPartners.registrationEpoch,
        approvedRoles: ocpiPartners.approvedRoles,
      })
      .from(ocpiPartners)
      .where(eq(ocpiPartners.id, auth.partnerId))
      .for('update');
    const refused = registrationRefusal(locked, partner.registrationEpoch);
    if (locked == null || refused != null) throw refusedRegistration(refused ?? 'not_found');

    // The claim: one of two concurrent registrations with the same token wins.
    const claimed = await tx
      .update(ocpiCredentialsTokens)
      .set({ isActive: false })
      .where(
        and(
          eq(ocpiCredentialsTokens.id, auth.tokenId),
          eq(ocpiCredentialsTokens.partnerId, auth.partnerId),
          eq(ocpiCredentialsTokens.kind, 'registration'),
          eq(ocpiCredentialsTokens.isActive, true),
        ),
      )
      .returning({ id: ocpiCredentialsTokens.id });
    if (claimed.length === 0) {
      throw new CredentialsError(401, OcpiStatusCode.CLIENT_ERROR, 'Invalid token');
    }

    await tx
      .update(ocpiPartners)
      .set({
        name,
        roles: declaredRolesOf(credentials.roles, partner),
        ourRoles: buildOurCredentials('').roles,
        status: 'connected',
        version,
        versionUrl: credentials.url,
        // The handshake is done: an operator-stored outbound token C retires.
        partnerRegistrationTokenEnc: null,
        objectsUnsentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(ocpiPartners.id, auth.partnerId));
    const roles = approvedRolesAfterHandshake(locked, declaredRolesOf(credentials.roles, partner));

    await replaceEndpoints(auth.partnerId, endpoints, tx);
    await storeReceivedToken(auth.partnerId, credentials.token, tx);
    // Every other issued token (another open registration token included)
    // retires; the new credentials token is the only one left.
    await deactivateTokens(auth.partnerId, 'issued', tx);
    const issued = await generateAndStoreToken(auth.partnerId, 'issued', tx);

    await auditPartnerHandshake(
      auth.partnerId,
      'registered',
      {
        name: partner.name,
        status: partner.status,
        version: partner.version,
        versionUrl: partner.versionUrl,
      },
      {
        name,
        status: 'connected',
        version,
        versionUrl: credentials.url,
        roles: credentials.roles,
        approvedRoles: roles.approved,
        endpointCount: endpoints.length,
      },
      'Partner registered through POST credentials',
      tx,
    );
    await auditHeldRoles(auth.partnerId, roles, tx);
    return issued;
  });

  return buildOurCredentials(newToken);
}

/**
 * PUT credentials (OCPI 2.3.0 7.2.3) with a credentials token. A partner
 * still pending (our outbound registration sent it this token, and it
 * answers with PUT) completes the handshake here: connected, its open
 * registration tokens and stored token C retired. A suspended partner may
 * rotate its tokens but stays suspended.
 */
export async function handleCredentialUpdate(
  credentials: OcpiCredentials,
  { partnerId, tokenId }: AuthenticatedToken,
  preferredVersion: OcpiVersion = '2.2.1',
): Promise<OcpiCredentials> {
  logger.info({ partnerId }, 'Updating credentials');

  const [current] = await db
    .select()
    .from(ocpiPartners)
    .where(eq(ocpiPartners.id, partnerId))
    .limit(1);
  if (current == null) {
    throw new CredentialsError(405, OcpiStatusCode.CLIENT_ERROR, 'Not registered');
  }
  assertRolesMatchPartner(credentials, current);

  let fetched: { version: OcpiVersion; endpoints: OcpiVersionDetail['endpoints'] };
  try {
    fetched = await fetchPartnerEndpoints(
      credentials.url,
      credentials.token,
      preferredVersion,
      current.allowPrivateNetwork,
      current.allowRawToken,
    );
  } catch (err) {
    unableToUseClientApi(err);
  }
  const { version, endpoints } = fetched;
  const name = credentials.roles[0]?.business_details.name ?? current.name;

  const newToken = await db.transaction(async (tx) => {
    // One credentials update per partner at a time: a parallel PUT waits here
    // and is refused then, since this one retired the token both came with.
    // The token writes below stay behind this lock.
    const [locked] = await tx
      .select({
        status: ocpiPartners.status,
        registrationEpoch: ocpiPartners.registrationEpoch,
        approvedRoles: ocpiPartners.approvedRoles,
      })
      .from(ocpiPartners)
      .where(eq(ocpiPartners.id, partnerId))
      .for('update');
    // An operator action since the first read ends this update too: a partner
    // disconnected meanwhile gets no new tokens. A connected partner updates
    // its credentials here, and a suspended one may, but stays suspended.
    const refused = registrationRefusal(locked, current.registrationEpoch);
    if (locked == null || refused === 'changed') throw refusedRegistration(refused ?? 'not_found');
    // The token the request came with, checked before the partner's versions
    // were read: another update, a new registration or an operator retired it
    // meanwhile, and whoever still holds it gets no new one.
    const presented = await tx
      .update(ocpiCredentialsTokens)
      .set({ isActive: false })
      .where(
        and(
          eq(ocpiCredentialsTokens.id, tokenId),
          eq(ocpiCredentialsTokens.partnerId, partnerId),
          eq(ocpiCredentialsTokens.isActive, true),
        ),
      )
      .returning({ id: ocpiCredentialsTokens.id });
    if (presented.length === 0) throw refusedRegistration('not_found');
    const completes = locked.status === 'pending';
    await tx
      .update(ocpiPartners)
      .set({
        name,
        roles: declaredRolesOf(credentials.roles, current),
        version,
        versionUrl: credentials.url,
        ...(completes
          ? {
              status: 'connected' as const,
              partnerRegistrationTokenEnc: null,
              objectsUnsentAt: new Date(),
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(ocpiPartners.id, partnerId));
    const roles = approvedRolesAfterHandshake(locked, declaredRolesOf(credentials.roles, current));

    await replaceEndpoints(partnerId, endpoints, tx);
    await storeReceivedToken(partnerId, credentials.token, tx);
    await deactivateTokens(partnerId, 'issued', tx);
    const issued = await generateAndStoreToken(partnerId, 'issued', tx);

    await auditPartnerHandshake(
      partnerId,
      completes ? 'registered' : 'updated',
      {
        name: current.name,
        status: locked.status,
        version: current.version,
        versionUrl: current.versionUrl,
      },
      {
        name,
        status: completes ? 'connected' : locked.status,
        version,
        versionUrl: credentials.url,
        roles: credentials.roles,
        endpointCount: endpoints.length,
      },
      completes
        ? 'Partner completed the registration through PUT credentials'
        : 'Partner updated its credentials through PUT credentials (tokens rotated)',
      tx,
    );
    await auditHeldRoles(partnerId, roles, tx);
    return issued;
  });

  return buildOurCredentials(newToken);
}

export async function handleUnregister(partnerId: string): Promise<void> {
  logger.info({ partnerId }, 'Unregistering partner');

  await db.transaction(async (tx) => {
    await tx
      .update(ocpiPartners)
      .set({ status: 'disconnected', ...endsRunningRegistration(), updatedAt: new Date() })
      .where(eq(ocpiPartners.id, partnerId));

    await tx
      .update(ocpiCredentialsTokens)
      .set({ isActive: false })
      .where(
        and(
          eq(ocpiCredentialsTokens.partnerId, partnerId),
          eq(ocpiCredentialsTokens.isActive, true),
        ),
      );

    await auditPartnerHandshake(
      partnerId,
      'disconnected',
      null,
      { status: 'disconnected' },
      'Partner unregistered through DELETE credentials',
      tx,
    );
  });
}

/**
 * Initiate outbound OCPI registration where WE are the Sender. The partner
 * has shared their one-time registration token (Token C) with us via OOB
 * channels; we stored it encrypted on `ocpi_partners.partner_registration_
 * token_enc`. This function decrypts it, calls the partner's /versions to
 * discover their /credentials endpoint, POSTs our credentials there, and
 * stores the Token B they hand back for ongoing outbound calls.
 *
 * Per the OCPI 2.2.1 registration flow Section 5.1.2:
 *   1. Sender (us) calls GET /versions on Receiver (partner) with Token C
 *   2. Sender calls GET on selected versionDetail URL with Token C
 *   3. Sender POSTs /credentials with body containing OUR new Token A
 *      (Receiver will use it to call us going forward) - using Token C
 *   4. Receiver responds with credentials containing THEIR new Token B
 *      (Sender uses it to call Receiver going forward)
 *   5. Token C is now retired on both sides
 */
export async function initiateRegistration(
  partnerId: string,
  preferredVersion: OcpiVersion = '2.2.1',
): Promise<OcpiCredentials> {
  logger.info({ partnerId }, 'Initiating outbound registration');

  const encKey = getEncryptionKey();
  if (encKey === '') {
    throw new Error('SETTINGS_ENCRYPTION_KEY not configured; cannot decrypt registration token');
  }

  // The start, in one transaction before any request: the partner may
  // register, its operator actions are counted from here, and token A is
  // stored. Token A is the token the partner calls us with from now on. It is
  // active before the POST (the partner reads our versions with it while it
  // answers), the earlier issued tokens stay active until the partner
  // accepted, and a failed handshake retires only this new token.
  const tokenA = generateToken();
  const tokenAHash = await argon2.hash(tokenA);
  const { partner, versionUrl, tokenC, tokenAId } = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(ocpiPartners)
      .where(eq(ocpiPartners.id, partnerId))
      .for('update');
    const refusal = registrationRefusal(row, null);
    if (row == null || refusal === 'not_found') throw new Error('Partner not found');
    if (refusal === 'suspended') throw new RegistrationFailure('PARTNER_SUSPENDED');
    // A connected partner updates its credentials with PUT, not a new POST.
    if (refusal != null)
      throw new RegistrationFailure('PARTNER_ALREADY_CONNECTED', 'Partner already connected');
    if (row.versionUrl == null || row.versionUrl === '') {
      throw new Error('Partner versionUrl not configured');
    }
    if (row.partnerRegistrationTokenEnc == null) {
      throw new RegistrationFailure(
        'PARTNER_REGISTRATION_TOKEN_REQUIRED',
        "Partner registration token not configured. Outbound registration requires the partner's OOB-shared Token C; set it via PATCH /v1/ocpi/partners/:id with partnerRegistrationToken.",
      );
    }
    // Pending while it registers: the partner may send PUT credentials while it
    // answers our POST, and that completes a pending partner only.
    if (row.status !== 'pending') {
      await tx
        .update(ocpiPartners)
        .set({ status: 'pending', updatedAt: new Date() })
        .where(eq(ocpiPartners.id, partnerId));
    }
    const [stored] = await tx
      .insert(ocpiCredentialsTokens)
      .values({
        partnerId,
        tokenHash: tokenAHash,
        tokenPrefix: tokenA.slice(0, 8),
        direction: 'issued',
        kind: 'credentials',
        isActive: true,
      })
      .returning({ id: ocpiCredentialsTokens.id });
    if (stored == null) throw new Error('Failed to store the credentials token');
    return {
      partner: row,
      versionUrl: row.versionUrl,
      tokenC: decryptString(row.partnerRegistrationTokenEnc, encKey),
      tokenAId: stored.id,
    };
  });
  const ourCredentials = buildOurCredentials(tokenA);

  /**
   * The attempt is over: token A goes, and the partner is what it was before.
   * Unless it is connected: then its PUT credentials, or a commit whose answer
   * was lost, completed the handshake, and token A may be the one it uses. A
   * failure here is logged, so the caller's own error is the one reported.
   */
  const withdraw = async (): Promise<void> => {
    try {
      await db.transaction(async (tx) => {
        const [now] = await tx
          .select({
            status: ocpiPartners.status,
            registrationEpoch: ocpiPartners.registrationEpoch,
          })
          .from(ocpiPartners)
          .where(eq(ocpiPartners.id, partnerId))
          .for('update');
        const untouched = now?.registrationEpoch === partner.registrationEpoch;
        if (untouched && now.status === 'connected') return;
        if (untouched && now.status === 'pending') {
          await tx
            .update(ocpiPartners)
            .set({ status: partner.status, updatedAt: new Date() })
            .where(eq(ocpiPartners.id, partnerId));
        }
        await tx
          .update(ocpiCredentialsTokens)
          .set({ isActive: false })
          .where(eq(ocpiCredentialsTokens.id, tokenAId));
      });
    } catch (err) {
      logger.error({ partnerId, err }, 'Withdrawing a failed OCPI registration failed');
    }
  };

  let theirCredentials: OcpiCredentials;
  let newEndpoints: OcpiVersionDetail['endpoints'];
  let version: OcpiVersion;
  try {
    // Step 1+2: discover partner's endpoints using Token C
    const discovered = await fetchPartnerEndpoints(
      versionUrl,
      tokenC,
      preferredVersion,
      partner.allowPrivateNetwork,
      partner.allowRawToken,
    );
    version = discovered.version;
    const credentialsEndpoint = discovered.endpoints.find((ep) => ep.identifier === 'credentials');
    if (credentialsEndpoint == null) {
      throw new RegistrationFailure(
        'PARTNER_ANSWER_UNUSABLE',
        'Partner does not expose a credentials endpoint',
      );
    }

    // Step 3: POST our credentials using Token C as bearer
    const client = new OcpiClient({
      token: tokenC,
      fromCountryCode: getOurCountryCode(),
      fromPartyId: getOurPartyId(),
      toCountryCode: partner.countryCode,
      toPartyId: partner.partyId,
      allowPrivateNetwork: partner.allowPrivateNetwork,
      rawToken: partner.allowRawToken,
    });

    const response = await client.post<OcpiCredentials>(credentialsEndpoint.url, ourCredentials);
    if (response.status_code >= OcpiStatusCode.CLIENT_ERROR) {
      throw new RegistrationFailure(
        'PARTNER_ANSWERED_WITH_ERROR',
        `Partner answered our credentials with ${String(response.status_code)}`,
      );
    }
    const received = response.data as OcpiCredentials | null;
    if (received == null || typeof received.token !== 'string' || received.token === '') {
      throw new RegistrationFailure('PARTNER_ANSWER_UNUSABLE', 'Partner returned no credentials');
    }
    theirCredentials = received;

    // The partner may return a new versions URL or endpoint list.
    ({ endpoints: newEndpoints } = await fetchPartnerEndpoints(
      theirCredentials.url,
      theirCredentials.token,
      version,
      partner.allowPrivateNetwork,
      partner.allowRawToken,
    ));
  } catch (err) {
    await withdraw();
    throw err;
  }

  const complete = (): Promise<'completed' | 'refused'> =>
    db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          status: ocpiPartners.status,
          registrationEpoch: ocpiPartners.registrationEpoch,
        })
        .from(ocpiPartners)
        .where(eq(ocpiPartners.id, partnerId))
        .for('update');
      const refusal = registrationRefusal(locked, partner.registrationEpoch);
      // The partner also sent PUT credentials while it answered our POST: that
      // completed the handshake, with the newest tokens on both sides.
      if (refusal === 'connected') return 'completed' as const;
      if (refusal != null) return 'refused' as const;

      // Step 4: store Token B (their token for our outbound calls) and retire
      // every issued token but Token A.
      await storeReceivedToken(partnerId, theirCredentials.token, tx);
      await tx
        .update(ocpiCredentialsTokens)
        .set({ isActive: false })
        .where(
          and(
            eq(ocpiCredentialsTokens.partnerId, partnerId),
            eq(ocpiCredentialsTokens.direction, 'issued'),
            eq(ocpiCredentialsTokens.isActive, true),
            ne(ocpiCredentialsTokens.id, tokenAId),
          ),
        );
      await replaceEndpoints(partnerId, newEndpoints, tx);

      // Step 5: Token C is now retired; clear the stored ciphertext.
      await tx
        .update(ocpiPartners)
        .set({
          status: 'connected',
          version,
          versionUrl: theirCredentials.url,
          partnerRegistrationTokenEnc: null,
          objectsUnsentAt: new Date(),
          // The roles its reply declares, stored as declared. The approved
          // roles stay the operator's (none until the operator approves some):
          // a registration never adopts a role.
          roles: declaredRolesOf(theirCredentials.roles, partner),
          updatedAt: new Date(),
        })
        .where(eq(ocpiPartners.id, partnerId));

      await auditPartnerHandshake(
        partnerId,
        'registered',
        { status: partner.status, version: partner.version, versionUrl: partner.versionUrl },
        {
          status: 'connected',
          version,
          versionUrl: theirCredentials.url,
          endpointCount: newEndpoints.length,
        },
        'Outbound registration completed (registration token retired)',
        tx,
      );
      return 'completed' as const;
    });
  let outcome: 'completed' | 'refused';
  try {
    outcome = await complete();
  } catch (err) {
    await withdraw();
    throw new RegistrationFailure(REGISTRATION_NOT_STORED, REGISTRATION_NOT_STORED, { cause: err });
  }
  if (outcome === 'refused') {
    await withdraw();
    throw new RegistrationFailure(REGISTRATION_STOPPED);
  }

  return theirCredentials;
}
