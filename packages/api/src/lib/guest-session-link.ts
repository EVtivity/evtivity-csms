// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { chargingStations, client, db, guestSessions, sites } from '@evtivity/database';
import { dispatchSystemNotification } from '@evtivity/lib';
import { deploymentPortalUrl } from './portal-url.js';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';

/** The stored form of the token of an emailed link. */
export function hashGuestLinkToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Emails a guest the link to the session just started, the way back after a lost
 * connection or a closed page. Without an email address nothing is sent. The link has a
 * token of its own, new with every email, so an earlier link (to a mistyped address) opens
 * nothing any more; only its hash is stored. It stays on PORTAL_URL. Fail-open (P9): the
 * session runs with or without it.
 */
export async function sendGuestSessionLink(
  sessionToken: string,
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    const [guest] = await db
      .select({
        email: guestSessions.guestEmail,
        language: guestSessions.language,
        stationId: guestSessions.stationOcppId,
        evseId: guestSessions.evseId,
        siteName: sites.name,
      })
      .from(guestSessions)
      .leftJoin(chargingStations, eq(chargingStations.stationId, guestSessions.stationOcppId))
      .leftJoin(sites, eq(sites.id, chargingStations.siteId))
      .where(eq(guestSessions.sessionToken, sessionToken));
    if (guest == null || guest.email === '') return;
    const linkToken = randomBytes(10).toString('hex');
    // Only while the address is the one read above: a correction meanwhile sends its own.
    const stored = await db
      .update(guestSessions)
      .set({ linkTokenHash: hashGuestLinkToken(linkToken) })
      .where(
        and(
          eq(guestSessions.sessionToken, sessionToken),
          eq(guestSessions.guestEmail, guest.email),
        ),
      )
      .returning({ id: guestSessions.id });
    if (stored.length === 0) return;
    await dispatchSystemNotification(
      client,
      'session.GuestStarted',
      { email: guest.email, ...(guest.language != null ? { language: guest.language } : {}) },
      {
        siteName: guest.siteName ?? '',
        stationId: guest.stationId,
        evseId: guest.evseId,
        sessionUrl: `${await deploymentPortalUrl()}/guest-session/${linkToken}`,
      },
      ALL_TEMPLATES_DIRS,
    );
  } catch (err) {
    log.warn({ err }, 'The link to the guest session was not sent');
  }
}
