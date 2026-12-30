// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type * as State from '@evtivity/services/station-security-state';

/**
 * The security of one station in memory, for unit tests of station-security.service.ts. The SQL
 * itself: 297-station-security-changes (integration).
 */
export interface StationSecurityStateFake {
  offered: string[];
  afterRestart?: boolean;
  mayUseCertificate: boolean;
  /** Null: nothing runs. */
  token: string | null;
  /** The columns of the station row one write changes. */
  onWrite: (columns: Record<string, unknown>) => void;
  /** The hash of the password the station uses. */
  inUse: () => unknown;
}

class SecurityChangeEndedError extends Error {
  readonly statusCode = 409;
  readonly code = 'STATION_CHANGE_IN_PROGRESS';
}

export function stationSecurityStateFake(state: StationSecurityStateFake): typeof State {
  /** Every write counts only while its change holds the station. */
  const write = <T>(claim: State.SecurityChangeClaim, work: () => T): Promise<T> =>
    claim.token === state.token
      ? Promise.resolve(work())
      : Promise.reject(new SecurityChangeEndedError('Another change of this station took over'));
  let changes = 0;
  return {
    SECURITY_CHANGE_DEADLINE_MS: 50_000,
    MAX_OFFERED_PASSWORDS: 3,
    SecurityChangeEndedError: SecurityChangeEndedError,
    claimSecurityChange: (stationDbId) => {
      if (state.token != null) return Promise.resolve(null);
      state.token = `change-${String(++changes)}`;
      return Promise.resolve({ stationDbId, token: state.token });
    },
    holdsSecurityChange: ({ token }) => Promise.resolve(state.token === token),
    releaseSecurityChange: ({ token }) => {
      if (state.token === token) state.token = null;
      return Promise.resolve();
    },
    awaitRestartForPassword: (claim) =>
      write(claim, () => {
        state.afterRestart = true;
      }),
    cancelPendingSecurityProfile: (claim, currentProfile) =>
      write(claim, () => {
        state.onWrite({ pendingSecurityProfile: null });
        if (currentProfile === 0) state.offered = [];
      }),
    dropStalePasswords: () => Promise.resolve([]),
    offeredPasswordOf: () => Promise.resolve(null),
    offerPassword: (claim, hash, options) =>
      write(claim, () => {
        if (state.offered.length >= 3) {
          if (options?.insteadOfOldest !== true) return false;
          state.offered.shift();
        }
        state.offered.push(hash);
        return true;
      }),
    withdrawPassword: (claim, hash) =>
      write(claim, () => {
        state.offered = state.offered.filter((h) => h !== hash);
      }),
    usePassword: (claim, hash, options) =>
      write(claim, () => {
        state.onWrite({ basicAuthPasswordHash: hash });
        if (options?.keepOffered !== true) state.offered = [];
      }),
    endOfferedPasswords: (claim) =>
      write(claim, () => {
        const any = state.offered.length > 0;
        state.offered = [];
        return any;
      }),
    isPasswordInUse: (_id, hash) => Promise.resolve(state.inUse() === hash),
    setPendingSecurityProfile: (claim, profile) =>
      write(claim, () => {
        state.onWrite({ pendingSecurityProfile: profile });
      }),
    setSecurityProfile: (claim, profile, hash) =>
      write(claim, () => {
        state.onWrite({ securityProfile: profile, pendingSecurityProfile: null });
        if (hash === undefined) return;
        state.onWrite({ basicAuthPasswordHash: hash });
        state.offered = [];
      }),
    setMayUseCertificate: (claim, may) =>
      write(claim, () => {
        state.mayUseCertificate = may;
      }),
    replaceStationSecurity: () => Promise.resolve(),
    setInstallationProfile: () => Promise.resolve(),
    toldOfProfile3Sql: () => 'false',
    securityChangeRunsSql: () => 'false',
  };
}
