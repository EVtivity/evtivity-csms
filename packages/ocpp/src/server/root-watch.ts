// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a station has as CSMS roots, noted with every command that asks for it or may change it.
// Every command to a station passes the CommandDispatcher, whoever sends it, so this is the one
// place.

import type postgres from 'postgres';
import type { Logger } from '@evtivity/lib';
import {
  noteBootTriggered,
  noteRootsChanged,
  noteRootsListed,
} from '@evtivity/services/charger-server-roots';
import { StationCallError } from './message-correlator.js';

/** 2.x and 1.6. */
const CSMS_ROOTS = ['CSMSRootCertificate', 'CentralSystemRootCertificate'];

type Response = Record<string, unknown>;

/** Whether the command, in the words of the station's version, may change its CSMS roots. */
export function changesRoots(action: string, payload: Response): boolean {
  // A hash names the certificate to delete, so its type is not known here.
  if (action === 'DeleteCertificate') return true;
  return action === 'InstallCertificate' && CSMS_ROOTS.includes(String(payload['certificateType']));
}

/** Whether the station answers the command with a BootNotification, although it does not start. */
export function triggersBoot(action: string, payload: Response): boolean {
  return action === 'TriggerMessage' && payload['requestedMessage'] === 'BootNotification';
}

/** Whether the command asks for all CSMS roots; without a type a station lists every certificate. */
export function asksForRoots(action: string, payload: Response): boolean {
  if (action !== 'GetInstalledCertificateIds') return false;
  const types = payload['certificateType'];
  const asked: unknown[] = Array.isArray(types) ? types : [types];
  return types == null || CSMS_ROOTS.some((root) => asked.includes(root));
}

/** The listed roots as OCPP 2.x names them; null for an answer that is no list. */
export function listedRoots(response: Response): unknown[] | null {
  const { status } = response;
  if (status === 'NotFound') return [];
  if (status !== 'Accepted') return null;
  // 1.6: hash data of the one type it was asked for.
  const old = response['certificateHashData'];
  if (Array.isArray(old)) {
    return old.map((certificateHashData: unknown) => ({
      certificateType: 'CSMSRootCertificate',
      certificateHashData,
    }));
  }
  const chain = response['certificateHashDataChain'];
  return Array.isArray(chain) ? (chain as unknown[]) : [];
}

export class RootWatch {
  constructor(
    private readonly sql: postgres.Sql,
    private readonly logger: Logger,
  ) {}

  /**
   * Sends the command. A change is noted before it goes out, or it does not go out, and once more
   * when its answer is there or missing: the station may have acted at any moment in between. A list
   * counts from the moment before the question.
   */
  async around(
    stationId: string,
    action: string,
    payload: Response,
    send: () => Promise<Response>,
  ): Promise<Response> {
    if (changesRoots(action, payload)) {
      await noteRootsChanged(this.sql, stationId);
      try {
        return await send();
      } finally {
        await this.quietly(stationId, noteRootsChanged(this.sql, stationId));
      }
    }
    if (triggersBoot(action, payload)) await noteBootTriggered(this.sql, stationId);
    if (!asksForRoots(action, payload)) return send();
    const [row] = await this.sql<{ now: Date | string }[]>`SELECT now() AS now`;
    const askedAt = new Date(row?.now ?? 0);
    try {
      const response = await send();
      const listed = listedRoots(response);
      if (listed != null) {
        await this.quietly(stationId, noteRootsListed(this.sql, stationId, listed, askedAt));
      }
      return response;
    } catch (err) {
      // It does not know the question: nobody needs to ask it again.
      if (err instanceof StationCallError) {
        await this.quietly(stationId, noteRootsListed(this.sql, stationId, null, askedAt));
      }
      throw err;
    }
  }

  /** The answer of the station stands: a note that fails leaves its roots Not Known. */
  private async quietly(stationId: string, note: Promise<void>): Promise<void> {
    try {
      await note;
    } catch (err) {
      this.logger.error({ err, stationId }, 'The roots of a station were not noted');
    }
  }
}
