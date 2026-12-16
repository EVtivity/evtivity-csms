// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Full or Differential SendLocalList (D01, D02). The CSMS stores the list a
 * station accepted with its version; when the station still reports that
 * version, only the changes go out, else the whole list.
 */

export interface LocalListItem {
  idToken: string;
  tokenType: string;
  authStatus: string;
  cacheExpiryDateTime: string | null;
}

/** The stored form of an accepted list (`station_local_auth_versions.synced_list`). */
export type LocalListSnapshot = LocalListItem[];

export interface SyncedLocalList {
  version: number | null;
  list: unknown;
}

export interface LocalListUpdate {
  updateType: 'Full' | 'Differential';
  /** Entries without `idTokenInfo` remove the token (Differential only). */
  localAuthorizationList: Record<string, unknown>[];
}

function key(item: { idToken: string; tokenType: string }): string {
  return `${item.tokenType}\u0000${item.idToken}`;
}

function entryOf(item: LocalListItem): Record<string, unknown> {
  return {
    idToken: { idToken: item.idToken, type: item.tokenType },
    idTokenInfo: {
      status: item.authStatus,
      ...(item.cacheExpiryDateTime != null
        ? { cacheExpiryDateTime: item.cacheExpiryDateTime }
        : {}),
    },
  };
}

/** The snapshot to store once the station accepted `items`. */
export function localListSnapshot(items: readonly LocalListItem[]): LocalListSnapshot {
  return items.map((item) => ({
    idToken: item.idToken,
    tokenType: item.tokenType,
    authStatus: item.authStatus,
    cacheExpiryDateTime: item.cacheExpiryDateTime,
  }));
}

function parseSnapshot(list: unknown): LocalListSnapshot | null {
  if (!Array.isArray(list)) return null;
  const items: LocalListSnapshot = [];
  for (const raw of list as unknown[]) {
    if (raw == null || typeof raw !== 'object') return null;
    const { idToken, tokenType, authStatus, cacheExpiryDateTime } = raw as Record<string, unknown>;
    if (typeof idToken !== 'string' || typeof tokenType !== 'string') return null;
    if (typeof authStatus !== 'string') return null;
    if (cacheExpiryDateTime != null && typeof cacheExpiryDateTime !== 'string') return null;
    items.push({
      idToken,
      tokenType,
      authStatus,
      cacheExpiryDateTime: cacheExpiryDateTime ?? null,
    });
  }
  return items;
}

/**
 * The update to send. Differential only when the station reports exactly the
 * version it last accepted from the CSMS and that list is stored; any other
 * answer (no answer, 0 or -1 for no list, a version changed elsewhere) sends
 * the whole list, so the station never keeps an entry the CSMS dropped.
 */
export function planLocalListUpdate(
  items: readonly LocalListItem[],
  synced: SyncedLocalList | null,
  stationVersion: number | null,
): LocalListUpdate {
  const full: LocalListUpdate = { updateType: 'Full', localAuthorizationList: items.map(entryOf) };
  if (synced?.version == null || synced.version <= 0) return full;
  if (stationVersion == null || stationVersion !== synced.version) return full;
  const before = parseSnapshot(synced.list);
  if (before == null) return full;
  const previous = new Map(before.map((item) => [key(item), item]));
  const changes: Record<string, unknown>[] = [];
  const current = new Set<string>();
  for (const item of items) {
    const k = key(item);
    current.add(k);
    const old = previous.get(k);
    if (
      old == null ||
      old.authStatus !== item.authStatus ||
      old.cacheExpiryDateTime !== item.cacheExpiryDateTime
    ) {
      changes.push(entryOf(item));
    }
  }
  for (const old of before) {
    if (!current.has(key(old))) {
      changes.push({ idToken: { idToken: old.idToken, type: old.tokenType } });
    }
  }
  return { updateType: 'Differential', localAuthorizationList: changes };
}

/** The list version from a GetLocalListVersion answer (2.x `versionNumber`, 1.6 `listVersion`). */
export function reportedListVersion(response: Record<string, unknown> | undefined): number | null {
  const value = response?.['versionNumber'] ?? response?.['listVersion'];
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}
