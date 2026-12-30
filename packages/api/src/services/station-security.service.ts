// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hash } from 'argon2';
import { eq } from 'drizzle-orm';
import {
  AppError,
  RefusedError,
  STATION_PASSWORD_HASH_OPTIONS,
  ValidationError,
  generateStationPassword,
  publishStationAuthInvalidation,
  validateStationPassword,
} from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { isOcpp21 } from '@evtivity/lib';
import type { Ocpp201NetworkInterface, StationOcppProtocol } from '@evtivity/lib';
import {
  client,
  db,
  chargingStations,
  connectionLogs,
  stationAuditLog,
  writeAudit,
} from '@evtivity/database';
import {
  certificateSignIn,
  mayStillSwitch,
  openCertificateInstall,
} from '@evtivity/services/certificate-install';
import {
  SECURITY_CHANGE_DEADLINE_MS,
  SecurityChangeEndedError,
  awaitRestartForPassword,
  cancelPendingSecurityProfile,
  claimSecurityChange,
  endOfferedPasswords,
  holdsSecurityChange,
  isPasswordInUse,
  offerPassword,
  releaseSecurityChange,
  setMayUseCertificate,
  setPendingSecurityProfile,
  setSecurityProfile,
  usePassword,
  withdrawPassword,
} from '@evtivity/services/station-security-state';
import {
  StationCommandFailedError,
  StationRefusedError,
  applyNetworkProfile,
  changeOutcome,
  getStationVariables,
  messageTimeoutSeconds,
  ocpp201NetworkTarget,
  openChangeSender,
  planNetworkProfile,
  prioritySlots,
  sendStationPassword,
  stationProtocolOf,
  upgradeSecurityProfile,
} from '@evtivity/services/station-security-switch';
import type { SecurityChangeClaim } from '@evtivity/services/station-security-state';
import type { ChangeSender, Offer, Taken } from '@evtivity/services/station-security-switch';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { config } from '../lib/config.js';
import { syncCssStationSecurity } from '../lib/css-pairing.js';

// The changes an operator makes to a station's Basic Auth password, security profile and address.
// The commands are in @evtivity/services/station-security-switch, everything that is stored goes
// through @evtivity/services/station-security-state. What a station may hold is accepted before the
// station hears of it, and taken back only when it certainly does not have it, so a failed change
// never locks a station out.

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

export interface SecurityChangeContext {
  actor: AuditActorInfo;
  log: Logger;
  /** When every change of this request must have ended (`Date.now()`); 50 s from now without one. */
  deadline?: number;
}

interface StationRow {
  id: string;
  stationId: string;
  ocppProtocol: string | null;
  securityProfile: number;
  pendingSecurityProfile: number | null;
  isOnline: boolean;
  hasPassword: boolean;
  ocppEndpointUrl: string | null;
}

const PASSWORD_ERRORS: Record<string, string> = {
  tooShort: 'Password is too short',
  tooLong: 'Password is too long',
  invalidCharacters: 'Password contains characters OCPP does not allow',
};

async function loadStation(stationDbId: string): Promise<StationRow> {
  const [row] = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      ocppProtocol: chargingStations.ocppProtocol,
      securityProfile: chargingStations.securityProfile,
      pendingSecurityProfile: chargingStations.pendingSecurityProfile,
      isOnline: chargingStations.isOnline,
      basicAuthPasswordHash: chargingStations.basicAuthPasswordHash,
      ocppEndpointUrl: chargingStations.ocppEndpointUrl,
    })
    .from(chargingStations)
    .where(eq(chargingStations.id, stationDbId));
  if (row == null) throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
  const { basicAuthPasswordHash, ...rest } = row;
  return { ...rest, hasPassword: basicAuthPasswordHash != null };
}

function assertValidPassword(password: string, station: StationRow): void {
  assertValidPasswordFor(password, stationProtocolOf(station));
}

function assertValidPasswordFor(password: string, protocol: StationOcppProtocol): void {
  const error = validateStationPassword(password, protocol);
  if (error != null) {
    const max = protocol === 'ocpp1.6' ? 20 : 40;
    throw new ValidationError(
      `${PASSWORD_ERRORS[error] ?? 'Invalid password'} (16-${String(max)} characters, letters, digits and * - _ = : + | @ .)`,
    );
  }
}

async function logConnectionEvent(
  station: StationRow,
  event: string,
  metadata: Record<string, unknown>,
  ctx: SecurityChangeContext,
): Promise<void> {
  try {
    await db.insert(connectionLogs).values({ stationId: station.id, event, metadata });
  } catch (err) {
    ctx.log.warn({ err, stationId: station.id }, 'Failed to write connection_logs row');
  }
}

async function audit(
  station: StationRow,
  notes: string,
  ctx: SecurityChangeContext,
): Promise<void> {
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: station.id,
      entityIdSnapshot: station.id,
      action: 'updated',
      ...ctx.actor,
      notes,
    },
    db,
    ctx.log,
  );
}

function hashStationPassword(password: string): Promise<string> {
  return hash(password, { ...STATION_PASSWORD_HASH_OPTIONS });
}

// Every OCPP process evicts the station's cached password check. Fail-open:
// the cache entry also binds the stored hash, which OCPP reads on every
// connection, so a lost message never lets an old password through.
async function invalidateStationAuth(
  station: StationRow,
  ctx: Pick<SecurityChangeContext, 'log'>,
): Promise<void> {
  await publishStationAuthInvalidation(getPubSub(), station.id, ctx.log);
}

/** One change while it holds the station. */
interface RunningChange {
  /** Every write names it: a change that lost the station stores nothing more. */
  claim: SecurityChangeClaim;
  sender: ChangeSender;
  /** What the station may use from now on, for the audit row of a change that fails. */
  open: Set<string>;
  /** The station took over a new password, whatever becomes of the rest. */
  passwordChanged: boolean;
}

/**
 * Runs one change of a station's password, security profile or address: nothing else changes them
 * meanwhile, and it ends at its deadline. A change that failed and left something stored says so.
 */
async function runChange<T>(
  stationDbId: string,
  what: string,
  ctx: SecurityChangeContext,
  work: (station: StationRow, change: RunningChange) => Promise<T>,
  resetNeeded?: () => Promise<boolean>,
): Promise<T> {
  await loadStation(stationDbId);
  const deadline = ctx.deadline ?? Date.now() + SECURITY_CHANGE_DEADLINE_MS;
  const claim = await claimSecurityChange(stationDbId);
  if (claim == null) {
    throw new AppError(
      'Another change of this station is in progress. Try again in a moment.',
      409,
      'STATION_CHANGE_IN_PROGRESS',
    );
  }
  const change: RunningChange = {
    claim,
    sender: openChangeSender({
      deadline,
      assertHeld: async () => {
        if (!(await holdsSecurityChange(claim))) throw new SecurityChangeEndedError();
      },
      ...(resetNeeded != null ? { resetNeeded } : {}),
    }),
    open: new Set(),
    passwordChanged: false,
  };
  try {
    // The installation of a certificate switches the profile and restarts the station itself, step
    // by step. Asked while this change holds the station: from then on no installation goes on.
    if ((await openCertificateInstall(client, stationDbId)) != null) {
      throw new AppError(
        'A certificate is being installed on this station, so its password, security profile and address cannot be changed now. Wait until that has ended, or cancel the installation',
        409,
        'CERTIFICATE_INSTALL_RUNNING',
      );
    }
    const station = await loadStation(stationDbId);
    try {
      return await work(station, change);
    } catch (err) {
      if (err instanceof SecurityChangeEndedError) {
        await audit(station, `${what} ended: another change took over`, ctx);
        throw err;
      }
      if (change.open.size === 0 && !change.passwordChanged) throw err;
      const kept = [...(change.passwordChanged ? ['new password in use'] : []), ...change.open];
      const code = err instanceof AppError ? err.code : 'INTERNAL_ERROR';
      await audit(station, `${what} failed (${code}), stored: ${kept.join(', ')}`, ctx);
      throw unfinished(err, change);
    }
  } finally {
    await releaseSecurityChange(claim).catch((err: unknown) => {
      // fail-open: the claim ends by itself.
      ctx.log.warn({ err, stationId: stationDbId }, 'Failed to release the change of a station');
    });
  }
}

/** The answer of a change that failed after something was stored. */
function unfinished(err: unknown, change: RunningChange): unknown {
  if (!(err instanceof StationRefusedError || err instanceof StationCommandFailedError)) return err;
  // Only the new password is in use; the CSMS knows that the rest did not happen.
  if (change.open.size === 0) {
    const { message, statusCode, code } = err;
    return new RefusedError(message, statusCode, code, { details: { passwordChanged: 1 } });
  }
  // Of an address there is nothing to accept, but the station may use the new one at its next start.
  return new AppError(
    'The station did not confirm the whole change. The CSMS accepts the old and the new settings for now.',
    504,
    'STATION_CHANGE_UNCONFIRMED',
  );
}

/** The last answer of the station was a no. */
function isRefusal(err: unknown): boolean {
  return (
    err instanceof StationRefusedError ||
    (err instanceof StationCommandFailedError && changeOutcome(err.result) === 'refused')
  );
}

const NEW_PASSWORD_OFFERED = 'new password accepted beside the old one';

/**
 * Accepts the password at the sign-in, sends the command that holds it, and takes it back only when
 * the station certainly does not have it.
 */
async function sendOfferedPassword<T>(
  station: StationRow,
  passwordHash: string,
  change: RunningChange,
  send: () => Promise<T>,
): Promise<T | 'accepted'> {
  const insteadOfOldest = station.securityProfile === 0;
  if (!(await offerPassword(change.claim, passwordHash, { insteadOfOldest }))) {
    throw new AppError(
      'The station has not confirmed the last three passwords and may use any of them. Wait until it has signed in with one of them, or accept only the old password on its Security tab.',
      409,
      'STATION_PASSWORDS_UNCONFIRMED',
    );
  }
  change.open.add(NEW_PASSWORD_OFFERED);
  try {
    return await send();
  } catch (err) {
    if (change.sender.outcome(err) !== 'unknown') {
      await withdrawPassword(change.claim, passwordHash);
      change.open.delete(NEW_PASSWORD_OFFERED);
      throw err;
    }
    // It has signed in with the new password meanwhile, and refuses the one it has.
    if (!isRefusal(err) || !(await isPasswordInUse(station.id, passwordHash))) throw err;
    return 'accepted';
  }
}

/**
 * Sends a new password as a command of its own; in use once the station accepted it (A01.FR.03).
 * One the station uses only after its next restart stays accepted beside the old one until then.
 */
async function sendNewPassword(
  station: StationRow,
  password: string,
  change: RunningChange,
  ctx: SecurityChangeContext,
): Promise<Taken> {
  const passwordHash = await hashStationPassword(password);
  const taken = await sendOfferedPassword(station, passwordHash, change, () =>
    sendStationPassword(station, password, change.sender.send),
  );
  if (taken === 'after_restart') {
    await awaitRestartForPassword(change.claim);
    return taken;
  }
  await usePassword(change.claim, passwordHash);
  change.open.delete(NEW_PASSWORD_OFFERED);
  change.passwordChanged = true;
  await invalidateStationAuth(station, ctx);
  return taken;
}

export interface PasswordChangeResult {
  // 'station': the station accepted it. 'stored': saved for a station that is
  // offline or does not use a password yet; configure it on the station.
  appliedTo: 'station' | 'stored';
  /** The station uses the new password after its next restart; both are accepted until then. */
  restartNeeded: boolean;
}

const afterRestartNote = (restartNeeded: boolean): string =>
  restartNeeded ? ', used after the next restart of the station' : '';

export async function changeStationPassword(
  stationDbId: string,
  password: string,
  ctx: SecurityChangeContext,
): Promise<PasswordChangeResult> {
  return runChange(stationDbId, 'Password change', ctx, (station, change) =>
    applyPassword(station, password, change, ctx),
  );
}

async function applyPassword(
  station: StationRow,
  password: string,
  change: RunningChange,
  ctx: SecurityChangeContext,
): Promise<PasswordChangeResult> {
  assertValidPassword(password, station);
  const usesPassword = station.securityProfile === 1 || station.securityProfile === 2;
  const appliedTo = station.isOnline && usesPassword ? 'station' : 'stored';
  let restartNeeded = false;
  if (appliedTo === 'station') {
    restartNeeded = (await sendNewPassword(station, password, change, ctx)) === 'after_restart';
  } else {
    await usePassword(change.claim, await hashStationPassword(password), {
      keepOffered: station.isOnline,
    });
    await invalidateStationAuth(station, ctx);
  }
  if (!station.isOnline) {
    await syncCssStationSecurity(station.stationId, {
      securityProfile: station.securityProfile,
      password,
    });
  }
  await logConnectionEvent(
    station,
    'password_changed',
    { changedBy: 'operator', appliedTo, ...(restartNeeded ? { restartNeeded } : {}) },
    ctx,
  );
  await audit(
    station,
    `Station credentials set (${appliedTo})${afterRestartNote(restartNeeded)}`,
    ctx,
  );
  return { appliedTo, restartNeeded };
}

export async function rotateStationPassword(
  stationDbId: string,
  ctx: SecurityChangeContext,
): Promise<Pick<PasswordChangeResult, 'restartNeeded'>> {
  return runChange(stationDbId, 'Password rotation', ctx, async (station, change) => {
    if (station.securityProfile !== 1 && station.securityProfile !== 2) {
      throw new AppError(
        'Credential rotation only applies to security profiles 1 and 2',
        400,
        'ROTATION_NOT_APPLICABLE',
      );
    }
    if (!station.isOnline) throw new AppError('Station is offline', 409, 'STATION_OFFLINE');
    const taken = await sendNewPassword(station, generateStationPassword(), change, ctx);
    const restartNeeded = taken === 'after_restart';
    await logConnectionEvent(
      station,
      'credentials_rotated',
      { rotatedBy: 'operator', ...(restartNeeded ? { restartNeeded } : {}) },
      ctx,
    );
    await audit(station, `Station credentials rotated${afterRestartNote(restartNeeded)}`, ctx);
    return { restartNeeded };
  });
}

/**
 * Only the password in use counts from now on: the way out when a station never confirms a new one.
 * A station that uses a new one is locked out, so the page asks first.
 */
export async function acceptOnlyOldPassword(
  stationDbId: string,
  ctx: SecurityChangeContext,
): Promise<void> {
  await runChange(stationDbId, 'End of the unconfirmed passwords', ctx, async (station, change) => {
    if (!(await endOfferedPasswords(change.claim))) return;
    await invalidateStationAuth(station, ctx);
    await audit(
      station,
      'New passwords the station did not confirm are not accepted any more',
      ctx,
    );
  });
}

export interface InitialStationPassword {
  // Plaintext for the paired simulator row (css_stations.password), null when
  // the station uses no password.
  password: string | null;
  // Value for charging_stations.basic_auth_password_hash on insert.
  passwordHash: string | null;
}

/**
 * Credentials for a station row that does not exist yet. A given password is
 * validated for the protocol; profiles 1 and 2 (Basic Auth) without one get a
 * generated password, so a simulator created with it can connect at once.
 * Profiles 0 and 3 use no password unless one is given.
 */
export async function initialStationPassword(opts: {
  ocppProtocol: StationOcppProtocol;
  securityProfile: number;
  password?: string | undefined;
}): Promise<InitialStationPassword> {
  const usesPassword = opts.securityProfile === 1 || opts.securityProfile === 2;
  const password = opts.password ?? (usesPassword ? generateStationPassword() : null);
  if (password == null) return { password: null, passwordHash: null };
  assertValidPasswordFor(password, opts.ocppProtocol);
  return { password, passwordHash: await hashStationPassword(password) };
}

export interface ProfileChangeResult {
  // 'updated': saved directly (offline station). 'pending': sent to the
  // station, applied when it connects with the new profile. 'unchanged'.
  status: 'updated' | 'pending' | 'unchanged';
}

export interface ProfileChangeOptions {
  // Network interface of the new network profile. Required for an online
  // OCPP 2.0.1 upgrade, ignored otherwise.
  ocppInterface?: Ocpp201NetworkInterface | undefined;
  /** The operator knows that a station which still switches to its certificate is shut out. */
  confirmMayStillSwitch?: boolean | undefined;
  /**
   * The operator knows that a station behind a Local Controller is shut out by security profile 3
   * when it has no certificate: the CSMS does not know of one.
   */
  confirmCertificateUnknown?: boolean | undefined;
}

export async function changeSecurityProfile(
  stationDbId: string,
  profile: number,
  password: string | undefined,
  ctx: SecurityChangeContext,
  options: ProfileChangeOptions = {},
): Promise<ProfileChangeResult> {
  return runChange(
    stationDbId,
    `Change to security profile ${String(profile)}`,
    ctx,
    (station, change) => applyProfile(station, profile, password, change, ctx, options),
    // OCPP 1.6 only: a station that signed in with the new profile has reconnected for it already.
    async () => {
      const now = await loadStation(stationDbId);
      return stationProtocolOf(now) !== 'ocpp1.6' || now.securityProfile !== profile;
    },
  );
}

/** Security profile 3 by hand: only for a station that can sign in with a certificate of its own. */
async function assertCertificate(
  stationDbId: string,
  options: ProfileChangeOptions,
): Promise<void> {
  const signIn = await certificateSignIn(client, stationDbId);
  if (signIn === 'no') {
    throw new AppError(
      'The CSMS has no valid certificate of this station, so security profile 3 would lock it out',
      409,
      'STATION_CERTIFICATE_MISSING',
    );
  }
  if (signIn === 'unknown' && options.confirmCertificateUnknown !== true) {
    throw new AppError(
      'The CSMS does not know whether this station has a certificate. Without one, security profile 3 locks it out',
      409,
      'STATION_CERTIFICATE_UNKNOWN',
    );
  }
}

async function applyProfile(
  station: StationRow,
  profile: number,
  password: string | undefined,
  change: RunningChange,
  ctx: SecurityChangeContext,
  options: ProfileChangeOptions,
): Promise<ProfileChangeResult> {
  // Profiles 1 and 2 take back a profile 3 the station was told of. Profile 0 shuts nobody out: it
  // lets the station in with its certificate too, and the state stays for the next change.
  const maySwitch = profile !== 3 && (await mayStillSwitch(client, station.id));
  if (maySwitch && profile !== 0 && options.confirmMayStillSwitch !== true) {
    throw new AppError(
      'The station may still switch to its new certificate by itself and would be shut out then',
      409,
      'CHARGER_MAY_STILL_SWITCH',
    );
  }
  if (maySwitch && profile === 0) await setMayUseCertificate(change.claim, true);
  const result = await moveToProfile(station, profile, password, change, ctx, options);
  if (profile !== 0) await setMayUseCertificate(change.claim, false);
  return result;
}

async function moveToProfile(
  station: StationRow,
  profile: number,
  password: string | undefined,
  change: RunningChange,
  ctx: SecurityChangeContext,
  options: ProfileChangeOptions,
): Promise<ProfileChangeResult> {
  const needsPassword = profile === 1 || profile === 2;
  if (password != null) assertValidPassword(password, station);

  if (profile === station.securityProfile) {
    if (password != null) await applyPassword(station, password, change, ctx);
    if (station.pendingSecurityProfile == null) return { status: 'unchanged' };
    // Saving the current profile cancels a pending upgrade.
    await cancelPendingSecurityProfile(change.claim, station.securityProfile);
    await audit(
      station,
      `Security profile upgrade to ${String(station.pendingSecurityProfile)} cancelled`,
      ctx,
    );
    return { status: 'updated' };
  }

  if (profile === 3) await assertCertificate(station.id, options);

  if (needsPassword && password == null && !station.hasPassword) {
    throw new AppError(
      'Password required when moving to security profile 1 or 2',
      400,
      'PASSWORD_REQUIRED',
    );
  }

  if (!station.isOnline) {
    // Provisioning: the station is configured on site to match.
    const passwordHash =
      password != null ? await hashStationPassword(password) : needsPassword ? undefined : null;
    await setSecurityProfile(change.claim, profile, passwordHash);
    await invalidateStationAuth(station, ctx);
    await syncCssStationSecurity(station.stationId, { securityProfile: profile, password });
    await audit(station, `Security profile set to ${String(profile)} (station offline)`, ctx);
    return { status: 'updated' };
  }

  // OCPP never lowers a connected station's profile (2.1 A05 remark, A05.FR.08-10).
  if (profile < station.securityProfile) {
    throw new AppError(
      'A connected station cannot be moved to a lower security profile over OCPP',
      400,
      'SECURITY_PROFILE_DOWNGRADE',
    );
  }

  const network = { tlsUrl: config.OCPP_STATION_TLS_URL, ocppInterface: options.ocppInterface };
  // Checked before anything is sent, so a refused request changes nothing.
  const network201 =
    stationProtocolOf(station) === 'ocpp2.0.1'
      ? ocpp201NetworkTarget(station, profile, network)
      : null;

  // A station that already uses a password keeps authenticating with it until
  // the upgrade completes, so a new password is applied first, on its own.
  const currentUsesPassword = station.securityProfile === 1 || station.securityProfile === 2;
  if (password != null && currentUsesPassword && needsPassword) {
    await applyPassword(station, password, change, ctx);
  }
  const newPassword = needsPassword && !currentUsesPassword ? password : undefined;
  /** The password that went out inside the network profile (2.1). */
  let hashInProfile: string | null = null;

  const pending = `security profile ${String(profile)} accepted beside ${String(station.securityProfile)}`;
  // The new profile is accepted before the station hears of it. Refused or never sent, the station
  // keeps what it has. Without an answer the new profile stays accepted beside the old one.
  const offer: Offer = async (send) => {
    await setPendingSecurityProfile(change.claim, profile);
    change.open.add(pending);
    try {
      await send();
    } catch (err) {
      if (change.sender.outcome(err) === 'unknown') {
        // The first try arrived when the station has switched: it refuses the value it has now
        // (A05.FR.01).
        if (isRefusal(err) && (await loadStation(station.id)).securityProfile === profile) return;
        throw err;
      }
      // An earlier upgrade may have arrived, so its profile comes back.
      await setPendingSecurityProfile(change.claim, station.pendingSecurityProfile, profile);
      change.open.delete(pending);
      if (hashInProfile != null) {
        await withdrawPassword(change.claim, hashInProfile);
        change.open.delete(NEW_PASSWORD_OFFERED);
      }
      throw err;
    }
  };
  await upgradeSecurityProfile(
    station,
    profile,
    newPassword == null
      ? undefined
      : {
          value: newPassword,
          send: async () => {
            await sendNewPassword(station, newPassword, change, ctx);
          },
          offer: async (send) => {
            const passwordHash = await hashStationPassword(newPassword);
            await sendOfferedPassword(station, passwordHash, change, send);
            hashInProfile = passwordHash;
          },
        },
    network,
    network201,
    offer,
    change.sender.send,
  );
  await logConnectionEvent(
    station,
    'security_profile_change_sent',
    { fromProfile: station.securityProfile, toProfile: profile },
    ctx,
  );
  await audit(station, `Security profile upgrade to ${String(profile)} sent to the station`, ctx);
  return { status: 'pending' };
}

export type EndpointMoveResult =
  // The station accepted the new network profile and resets when idle.
  | { status: 'sent' }
  // OCPP 1.6 has no command for the endpoint URL (OCPP-J 1.6 3.1.1), or the
  // station is offline: the operator enters the URL on the station.
  | { status: 'manual' };

/**
 * Points a station at another OCPP endpoint with its current security
 * profile and credentials: a Local Controller's station URL when it joins one,
 * the CSMS URL when it leaves (plan 8.2). OCPP 2.1 copies the active slot's
 * interface and timeout; OCPP 2.0.1 needs the operator's interface. The
 * password stays as it is, so a station that falls back to its old slot
 * (B10.FR.03) still connects. Sent only to an online 2.x station.
 */
export async function moveStationEndpoint(
  stationDbId: string,
  ocppCsmsUrl: string,
  ctx: SecurityChangeContext,
  options: ProfileChangeOptions = {},
): Promise<EndpointMoveResult> {
  return runChange(stationDbId, 'Address change', ctx, async (station, change) => {
    const { send } = change.sender;
    const protocol = stationProtocolOf(station);
    if (!station.isOnline || protocol === 'ocpp1.6') return { status: 'manual' };
    const [priority, ocppInterface, messageTimeout] = isOcpp21(protocol)
      ? await activeSlotSettings(station, send)
      : await ocpp201SlotSettings(station, options.ocppInterface, send);
    await applyNetworkProfile(
      station,
      planNetworkProfile(prioritySlots(priority), {
        ocppVersion: 'OCPP20',
        ocppInterface,
        ocppTransport: 'JSON',
        messageTimeout: messageTimeoutSeconds(messageTimeout),
        ocppCsmsUrl,
        securityProfile: station.securityProfile,
      }),
      // From the priority list on the station uses the new address at its next restart.
      async (sendPriority) => {
        const opened = `network profile to ${ocppCsmsUrl} may be in use`;
        change.open.add(opened);
        try {
          await sendPriority();
        } catch (err) {
          if (change.sender.outcome(err) !== 'unknown') change.open.delete(opened);
          throw err;
        }
      },
      send,
    );
    await logConnectionEvent(station, 'endpoint_change_sent', { ocppCsmsUrl }, ctx);
    await audit(station, `Network profile to ${ocppCsmsUrl} sent to the station`, ctx);
    return { status: 'sent' };
  });
}

async function activeSlotSettings(
  station: StationRow,
  send: ChangeSender['send'],
): Promise<[string | undefined, string, string | undefined]> {
  const [priority] = await getStationVariables(
    station,
    [{ component: 'OCPPCommCtrlr', variable: 'NetworkConfigurationPriority' }],
    send,
  );
  const activeSlot = prioritySlots(priority)[0] ?? '';
  const [ocppInterface, messageTimeout] = await getStationVariables(
    station,
    [
      { component: 'NetworkConfiguration', instance: activeSlot, variable: 'OcppInterface' },
      { component: 'NetworkConfiguration', instance: activeSlot, variable: 'MessageTimeout' },
    ],
    send,
  );
  return [priority, ocppInterface ?? 'Wired0', messageTimeout];
}

async function ocpp201SlotSettings(
  station: StationRow,
  ocppInterface: Ocpp201NetworkInterface | undefined,
  send: ChangeSender['send'],
): Promise<[string | undefined, string, string | undefined]> {
  if (ocppInterface == null) {
    throw new ValidationError(
      'ocppInterface is required to change the endpoint of a connected OCPP 2.0.1 station',
    );
  }
  const [priority, messageTimeout] = await getStationVariables(
    station,
    [
      { component: 'OCPPCommCtrlr', variable: 'NetworkConfigurationPriority' },
      { component: 'OCPPCommCtrlr', variable: 'MessageTimeout', variableInstance: 'Default' },
    ],
    send,
  );
  return [priority, ocppInterface, messageTimeout];
}

/** The public TLS OCPP URL of the CSMS (OCPP_STATION_TLS_URL), or null when not configured. */
export function csmsStationTlsUrl(): string | null {
  const url = config.OCPP_STATION_TLS_URL;
  return url == null || url === '' ? null : url;
}
