// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

vi.mock('../middleware/rbac.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../middleware/rbac.js')>()),
  authorize: () => async () => {},
  authorizeStationWrite: () => async () => {},
}));

import { issueFieldErrors } from '../lib/framework-error.js';
import { loadManagementRoutes } from '../routes/load-management.js';
import { unitLoadBudgetRoutes } from '../routes/unit-load-budgets.js';
import { securitySettingsRoutes } from '../routes/security-settings.js';
import { ssoSettingsRoutes } from '../routes/sso-settings.js';
import { settingsRoutes } from '../routes/settings.js';
import { neviRoutes } from '../routes/nevi.js';
import { legalDocumentSetRoutes } from '../routes/legal-document-set.js';
import { aiInsightScopeRoutes } from '../routes/ai-insight-scope.js';

/**
 * A route that keeps what a save leaves out must refuse what it does not know:
 * a misspelled field answered 200 and changed nothing, and null was read as
 * false (load management off).
 */
describe('a route that takes partial saves', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    // The answer of the app (app.ts), through the error schema of each route.
    app.setErrorHandler((error: Error & { statusCode?: number; details?: unknown }, _r, reply) => {
      void reply.status(error.statusCode ?? 500).send({
        error: error.message,
        code: 'VALIDATION_ERROR',
        details: issueFieldErrors(error.details),
      });
    });
    for (const routes of [
      loadManagementRoutes,
      unitLoadBudgetRoutes,
      securitySettingsRoutes,
      ssoSettingsRoutes,
      settingsRoutes,
      neviRoutes,
      legalDocumentSetRoutes,
      aiInsightScopeRoutes,
    ]) {
      routes(app);
    }
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  const SITE = '/sites/sit_000000000001';
  const STATION = `${SITE}/stations/sta_000000000001`;

  it.each([
    [`${SITE}/load-management`, 'enabled', 'isEnabled'],
    [`${STATION}/units/unt_000000000001/load-budget`, 'percent', 'maxCurrentA'],
    [`${STATION}/load-limit-settings`, 'limitMethod', 'mode'],
    ['/security/password-policy', 'length', 'minLength'],
    ['/security/sessions', 'operatorMinutes', 'operatorAccessMinutes'],
    ['/security/recaptcha', 'key', 'enabled'],
    ['/security/mfa', 'require', 'totpEnabled'],
    ['/sso/settings', 'enable', 'enabled'],
    ['/settings/smtp', 'hostname', 'host'],
    ['/settings/einvoice-endpoint', 'endpointId', 'id'],
    ['/settings/ai/insights-scope', 'modes', 'mode'],
    ['/legal-documents/order', 'moves', 'keys'],
    ['/nevi/station-data/sta_000000000001', 'operator', null],
  ])('PUT %s refuses the unknown field %s and null for %s', async (url, unknown, noNull) => {
    const refused = await app.inject({ method: 'PUT', url, payload: { [unknown]: false } });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json()).toMatchObject({ error: `Unknown field ${unknown}` });
    if (noNull == null) return;
    const empty = await app.inject({ method: 'PUT', url, payload: { [noNull]: null } });
    expect(empty.statusCode, empty.body).toBe(400);
    expect(empty.json<{ error: string }>().error).toContain(`${noNull} takes no null`);
  });
});
