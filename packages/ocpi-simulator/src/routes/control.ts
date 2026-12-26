// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { state, findPartnerEndpoint } from '../state.js';
import { ocpiGet, ocpiPost, ocpiPut } from '../client.js';
import {
  simCdr,
  simLocation,
  simLocationId,
  simSession,
  testToken,
  type SimDriverToken,
} from '../cpo-objects.js';

const TOKEN_PAGE = 50;

/** An OCPI id (CiString(36)) that is a safe URL path segment. */
const OCPI_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

function notRegistered(): Record<string, unknown> {
  return { error: 'Not registered with target. Set OCPI_REGISTRATION_TOKEN and restart.' };
}

export function controlRoutes(app: FastifyInstance): void {
  // GET /sim/state - dump current state
  app.get('/sim/state', () => {
    return {
      role: state.role,
      identity: {
        countryCode: state.countryCode,
        partyId: state.partyId,
        name: state.name,
        baseUrl: state.baseUrl,
      },
      isRegistered: state.isRegistered,
      testTokenUid: state.testTokenUid,
      partnerEndpoints: state.partnerEndpoints,
      receivedSessions: state.receivedSessions,
      receivedCdrs: state.receivedCdrs,
      receivedLocations: state.receivedLocations,
      receivedCommands: state.receivedCommands,
      receivedTokens: state.receivedTokens,
      commandResults: state.commandResults,
    };
  });

  if (state.role === 'emsp') {
    registerEmspControls(app);
  } else {
    registerCpoControls(app);
  }
}

function registerEmspControls(app: FastifyInstance): void {
  // POST /sim/push-token - push our test token to the CPO token receiver
  app.post('/sim/push-token', async (_request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const url = findPartnerEndpoint('tokens', 'RECEIVER');
    if (url == null) {
      await reply.status(503).send({ error: 'CPO tokens receiver endpoint not found' });
      return;
    }

    const token = {
      uid: state.testTokenUid,
      type: 'RFID',
      contract_id: `${state.countryCode}-SIM-${state.testTokenUid}`,
      issuer: state.name,
      valid: true,
      whitelist: 'ALLOWED',
      country_code: state.countryCode,
      party_id: state.partyId,
      last_updated: new Date().toISOString(),
    };

    const tokenUrl = `${url}/${state.countryCode}/${state.partyId}/${state.testTokenUid}`;
    await ocpiPut(tokenUrl, token);
    app.log.info({ tokenUrl }, 'Pushed test token to CPO');
    return { pushed: token };
  });

  // POST /sim/pull-locations - pull locations from CPO sender
  app.post('/sim/pull-locations', async (_request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const url = findPartnerEndpoint('locations', 'SENDER');
    if (url == null) {
      await reply.status(503).send({ error: 'CPO locations sender endpoint not found' });
      return;
    }

    const locations = await ocpiGet<unknown[]>(url);
    app.log.info({ count: locations.length }, 'Pulled locations from CPO');
    return { count: locations.length, locations };
  });

  // POST /sim/start-session - send START_SESSION command to CPO
  app.post('/sim/start-session', async (request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const body = request.body as {
      location_id: string;
      evse_uid?: string;
      connector_id?: string;
    } | null;

    if (body == null || typeof body.location_id !== 'string') {
      await reply.status(400).send({ error: 'Body must include location_id' });
      return;
    }

    const url = findPartnerEndpoint('commands', 'RECEIVER');
    if (url == null) {
      await reply.status(503).send({ error: 'CPO commands receiver endpoint not found' });
      return;
    }

    const responseUrl = `${state.baseUrl}/ocpi/2.2.1/emsp/commands/START_SESSION/callback`;

    const command: Record<string, unknown> = {
      response_url: responseUrl,
      token: {
        uid: state.testTokenUid,
        type: 'RFID',
        contract_id: `${state.countryCode}-SIM-${state.testTokenUid}`,
        issuer: state.name,
        valid: true,
        whitelist: 'ALLOWED',
        country_code: state.countryCode,
        party_id: state.partyId,
        last_updated: new Date().toISOString(),
      },
      location_id: body.location_id,
    };

    if (body.evse_uid != null) command['evse_uid'] = body.evse_uid;
    if (body.connector_id != null) command['connector_id'] = body.connector_id;

    const result = await ocpiPost(`${url}/START_SESSION`, command);
    app.log.info({ result }, 'Sent START_SESSION command');
    return { sent: command, response: result };
  });

  // POST /sim/stop-session - send STOP_SESSION command to CPO
  app.post('/sim/stop-session', async (request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const body = request.body as { session_id: string } | null;
    if (body == null || typeof body.session_id !== 'string') {
      await reply.status(400).send({ error: 'Body must include session_id' });
      return;
    }

    const url = findPartnerEndpoint('commands', 'RECEIVER');
    if (url == null) {
      await reply.status(503).send({ error: 'CPO commands receiver endpoint not found' });
      return;
    }

    const responseUrl = `${state.baseUrl}/ocpi/2.2.1/emsp/commands/STOP_SESSION/callback`;
    const command = { response_url: responseUrl, session_id: body.session_id };

    const result = await ocpiPost(`${url}/STOP_SESSION`, command);
    app.log.info({ sessionId: body.session_id, result }, 'Sent STOP_SESSION command');
    return { sent: command, response: result };
  });
}

/**
 * The token a session or CDR names: our test token, or with `token_uid` that
 * token of the partner's own drivers, read from the partner (null when it has
 * none). It makes a driver of the partner charge at the simulated operator.
 */
async function driverToken(uid: string | undefined): Promise<SimDriverToken | null> {
  if (uid == null) return testToken();
  const url = findPartnerEndpoint('tokens', 'SENDER');
  if (url == null) return null;
  for (let offset = 0; ; offset += TOKEN_PAGE) {
    const page = await ocpiGet<SimDriverToken[]>(
      `${url}?offset=${String(offset)}&limit=${String(TOKEN_PAGE)}`,
    );
    const found = page.find((token) => token.uid === uid);
    if (found != null) {
      const { type, contract_id, country_code, party_id } = found;
      return { uid, type, contract_id, country_code, party_id };
    }
    if (page.length === 0) return null;
  }
}

function registerCpoControls(app: FastifyInstance): void {
  // POST /sim/push-location - push a simulated location to the eMSP receiver
  app.post('/sim/push-location', async (_request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const url = findPartnerEndpoint('locations', 'RECEIVER');
    if (url == null) {
      await reply.status(503).send({ error: 'eMSP locations receiver endpoint not found' });
      return;
    }

    const location = simLocation();
    const locationUrl = `${url}/${state.countryCode}/${state.partyId}/${simLocationId()}`;
    await ocpiPut(locationUrl, location);
    app.log.info({ locationUrl }, 'Pushed location to eMSP');
    return { pushed: location };
  });

  // POST /sim/push-session - push a simulated session to the eMSP receiver
  app.post('/sim/push-session', async (request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const url = findPartnerEndpoint('sessions', 'RECEIVER');
    if (url == null) {
      await reply.status(503).send({ error: 'eMSP sessions receiver endpoint not found' });
      return;
    }

    const body = request.body as {
      session_id?: string;
      kwh?: number;
      status?: string;
      token_uid?: string;
    } | null;
    const sessionId = body?.session_id ?? `SIM-SESSION-${Date.now().toString()}`;
    // The id is a path segment of the push URL: an OCPI id (CiString(36)) in
    // URL-safe characters, never `..` or a `/`.
    if (typeof sessionId !== 'string' || !OCPI_ID_PATTERN.test(sessionId)) {
      await reply.status(400).send({ error: 'session_id must be 1-36 letters, digits, ., _ or -' });
      return;
    }
    const status = body?.status ?? 'ACTIVE';
    if (status !== 'ACTIVE' && status !== 'COMPLETED') {
      await reply.status(400).send({ error: 'status must be ACTIVE or COMPLETED' });
      return;
    }
    const token = await driverToken(body?.token_uid);
    if (token == null) {
      await reply.status(404).send({ error: 'The partner has no token with this token_uid' });
      return;
    }

    const session = simSession({
      id: sessionId,
      token,
      kwh: body?.kwh ?? 0,
      status,
      start: new Date(),
    });

    const sessionUrl = `${url}/${state.countryCode}/${state.partyId}/${sessionId}`;
    await ocpiPut(sessionUrl, session);
    app.log.info({ sessionId }, 'Pushed session to eMSP');
    return { pushed: session };
  });

  // POST /sim/push-cdr - push a simulated CDR to the eMSP receiver
  app.post('/sim/push-cdr', async (request, reply) => {
    if (!state.isRegistered) {
      await reply.status(503).send(notRegistered());
      return;
    }

    const url = findPartnerEndpoint('cdrs', 'RECEIVER');
    if (url == null) {
      await reply.status(503).send({ error: 'eMSP CDRs receiver endpoint not found' });
      return;
    }

    const body = request.body as {
      session_id?: string;
      total_energy?: number;
      token_uid?: string;
    } | null;
    const cdrId = `SIM-CDR-${Date.now().toString()}`;
    const token = await driverToken(body?.token_uid);
    if (token == null) {
      await reply.status(404).send({ error: 'The partner has no token with this token_uid' });
      return;
    }

    const cdr = simCdr({
      id: cdrId,
      token,
      kwh: body?.total_energy ?? 10,
      start: new Date(Date.now() - 3_600_000),
      end: new Date(),
      sessionId: body?.session_id,
    });

    await ocpiPost(url, cdr);
    app.log.info({ cdrId }, 'Pushed CDR to eMSP');
    return { pushed: cdr };
  });
}
