// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isDeepStrictEqual } from 'node:util';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance, RouteOptions } from 'fastify';

// Every route the app registers, with its schema, captured as Fastify adds it.
const captured = vi.hoisted(() => [] as Array<{ method: string; url: string; schema: unknown }>);
const capture = vi.hoisted(() => ({ on: true }));

// The defaults the OpenAPI generator sets so the app builds without a running stack.
vi.hoisted(() => {
  process.env['OCPP_PORT'] ??= '3003';
});

vi.mock('fastify', async (importOriginal) => {
  const mod = await importOriginal<{ default: (opts?: unknown) => FastifyInstance }>();
  const original = mod.default;
  const wrapped = Object.assign((opts?: unknown): FastifyInstance => {
    const instance = original(opts);
    instance.addHook('onRoute', (route: RouteOptions) => {
      if (!capture.on) return;
      captured.push({
        method: Array.isArray(route.method) ? route.method.join(',') : route.method,
        url: route.url,
        schema: route.schema,
      });
    });
    return instance;
  }, original);
  return { ...mod, default: wrapped, fastify: wrapped };
});

// The replies the API error handler sends at 400 for a request it refused:
// a schema failure (details by field), a zod refusal (no details) and a
// ValidationError that names its field.
const VALIDATION_REPLIES: Record<string, unknown>[] = [
  {
    error: 'body/name must be string',
    code: 'VALIDATION_ERROR',
    details: { name: 'must be string' },
  },
  { error: 'Required', code: 'VALIDATION_ERROR' },
  { error: 'Invalid IP address', code: 'VALIDATION_ERROR', field: 'ipAddress' },
];

let app: FastifyInstance | undefined;
let Fastify: (opts?: unknown) => FastifyInstance;

beforeAll(async () => {
  Fastify = (await import('fastify')).default as unknown as typeof Fastify;
  const { buildApp } = await import('../app.js');
  const built = await buildApp({ logger: false });
  await built.ready();
  app = built;
  // The probes below register routes of their own.
  capture.on = false;
}, 60_000);

afterAll(async () => {
  await app?.close();
});

interface BadRequestRoute {
  route: string;
  schema: unknown;
}

function badRequestRoutes(): BadRequestRoute[] {
  const out: BadRequestRoute[] = [];
  for (const { method, url, schema } of captured) {
    if (method === 'HEAD') continue;
    const response = (schema as { response?: Record<string, unknown> } | undefined)?.response;
    const badRequest = response?.['400'] ?? response?.['4xx'];
    if (badRequest == null) continue;
    out.push({ route: `${method} ${url}`, schema: badRequest });
  }
  return out;
}

/**
 * Sends each validation reply through the route's own 400 serializer and
 * names the routes where it fails (a 500) or comes out changed.
 */
async function refusedValidationReplies(routes: BadRequestRoute[]): Promise<string[]> {
  const probe = Fastify({ logger: false });
  const problems: string[] = [];
  probe.setErrorHandler((error: unknown, request, reply) => {
    problems.push(`${request.headers['x-route'] as string}: ${(error as Error).message}`);
    void reply.status(500).send('serialization failed');
  });
  routes.forEach(({ schema }, i) => {
    probe.post(
      `/probe/${String(i)}`,
      { schema: { response: { 400: schema } } },
      (request, reply) => {
        const index = Number(request.headers['x-reply']);
        void reply.status(400).send(VALIDATION_REPLIES[index]);
      },
    );
  });
  await probe.ready();
  for (const [i, { route }] of routes.entries()) {
    for (const [index, body] of VALIDATION_REPLIES.entries()) {
      const res = await probe.inject({
        method: 'POST',
        url: `/probe/${String(i)}`,
        headers: { 'x-route': route, 'x-reply': String(index) },
      });
      if (res.statusCode !== 400) {
        problems.push(`${route}: reply ${String(index)} answered ${String(res.statusCode)}`);
      } else if (JSON.stringify(res.json()) !== JSON.stringify(body)) {
        problems.push(`${route}: reply ${String(index)} serialized as ${res.body}`);
      }
    }
  }
  await probe.close();
  return [...new Set(problems)];
}

/** The routes with a response schema at an error status, as registered. */
interface ErrorRoute {
  route: string;
  status: number;
  schema: JsonSchema;
  /** The fields of the request, which a validation reply names in `details`. */
  requestFields: Set<string>;
}

interface JsonSchema {
  properties?: Record<string, JsonSchema>;
  anyOf?: JsonSchema[];
  enum?: unknown[];
}

function errorRoutes(): ErrorRoute[] {
  const out: ErrorRoute[] = [];
  for (const { method, url, schema } of captured) {
    if (method === 'HEAD') continue;
    const parts = schema as
      | { response?: Record<string, JsonSchema>; body?: JsonSchema; querystring?: JsonSchema }
      | undefined;
    const response = parts?.response;
    const requestFields = new Set([
      ...propertyNames(parts?.body),
      ...propertyNames(parts?.querystring),
    ]);
    for (const [status, body] of Object.entries(response ?? {})) {
      if (Number(status) >= 400) {
        out.push({
          route: `${method} ${url}`,
          status: Number(status),
          schema: body,
          requestFields,
        });
      }
    }
  }
  return out;
}

/** The codes a schema lists. */
function codesOf(schema: JsonSchema): string[] {
  return (schema.properties?.['code']?.enum ?? []).filter((c) => typeof c === 'string');
}

/** The property names of an object schema, in every shape it allows. */
function propertyNames(schema: JsonSchema | undefined): string[] {
  return [schema, ...(schema?.anyOf ?? [])].flatMap((s) => Object.keys(s?.properties ?? {}));
}

type Extra = Record<string, unknown>;
const NONE: Extra[] = [{}];

const OWED = {
  owed: [
    {
      key: 'terms',
      type: 'terms',
      versionId: 'v1',
      versionNumber: 2,
      requirement: 'accept',
    },
  ],
};
const REFUSED_PERMISSIONS: Extra[] = [{ details: { permissions: ['sites:write'] } }];
const HOLD: Extra[] = [{ details: { holdReleased: false } }];
/** Refused before or after the hold of a guest start. */
const MAYBE_HOLD: Extra[] = [{}, ...HOLD];
const IMPACT: Extra[] = [{ details: { sessions: 2, reservations: 1 } }];

/**
 * What each code really sends beside `error` and `code`, for every code of a status whose
 * schema types `details`, and for the codes whose schema requires another field. A code that
 * joins such a schema fails the test until it is listed here with what its sender sends.
 * What only some routes send with a code is in SENT_BY_ROUTE.
 */
const SENT_WITH_CODE: Record<string, Extra[]> = {
  AI_ATTACHMENT_REJECTED: NONE,
  AI_ATTACHMENT_TOO_LARGE: NONE,
  CONNECTOR_NOT_AVAILABLE: NONE,
  CONNECTOR_RESERVED: NONE,
  DATA_PLAN_SETTING_IN_TEMPLATE: [{ details: { variables: ['APN'] } }],
  DRIVER_INACTIVE: NONE,
  EMAIL_REQUIRED: NONE,
  ENERGY_ASSET_NEEDS_THREE_PHASES: [{ field: 'phases' }],
  ENERGY_ASSET_READING_OUTDATED: [{ field: 'reportedAt' }],
  EVSE_ALREADY_RESERVED: NONE,
  EVSE_IN_USE: NONE,
  EVSE_OUT_OF_SERVICE: NONE,
  FINANCE_ROLE_ALL_SITES_REQUIRED: NONE,
  FINANCE_ROLE_PERMISSION_NOT_ALLOWED: REFUSED_PERMISSIONS,
  FLEET_INVITATION_RATE_LIMITED: [
    { details: { limit: 'address', max: 5, retryAfterSeconds: 3600 } },
  ],
  FLEET_USER_PERMISSION_NOT_ALLOWED: REFUSED_PERMISSIONS,
  GUEST_START_CLOSED: NONE,
  GUEST_START_IN_PROGRESS: NONE,
  INVALID_CIRCUIT: NONE,
  INVALID_FLEET_IDS: NONE,
  INVALID_PASSWORD: NONE,
  INVALID_PERMISSIONS: REFUSED_PERMISSIONS,
  INVALID_SITE_IDS: NONE,
  INVOICE_LETTERHEAD_REJECTED: [{ details: { reason: 'not_own_upload' } }],
  INVOICE_LETTERHEAD_TOO_LARGE: NONE,
  LEGAL_ACCEPTANCE_REQUIRED: [{ details: OWED }],
  LEGAL_DOCUMENT_LIMIT: [{ details: { limit: 20 } }],
  LEGAL_DOCUMENT_SYSTEM: NONE,
  LEGAL_DOCUMENT_VERSION_STALE: [{ details: OWED }],
  LOAD_MIN_POWER_DC_ONLY: NONE,
  LOAD_MIN_POWER_EXCEEDS_CAPACITY: [
    { details: { minPowerKw: 30, nodeName: 'Panel 1', nodeType: 'panel', capacityKw: 22.1 } },
  ],
  LOAD_MIN_POWER_EXCEEDS_STATION: [{ details: { minPowerKw: 30, maxPowerKw: 22.08 } }],
  LOCAL_CONTROLLER_ORGANIZATION_CHANGED: [{ details: { csoName: '' } }],
  MAINTENANCE_ACTIVE: NONE,
  MAINTENANCE_ALREADY_ACTIVE: NONE,
  MAINTENANCE_IMPACT_CHANGED: IMPACT,
  MAINTENANCE_OVERLAPS_EXISTING: NONE,
  MFA_CHALLENGE_EXHAUSTED: NONE,
  MFA_CODE_INVALID: NONE,
  OCPP_VERSION_MISMATCH: NONE,
  OVERSUBSCRIPTION_EXCEEDED: [{ details: { connectedKw: 120.5, allowedKw: 100 } }],
  PAYMENT_FAILED: [...HOLD, { details: { reason: 'card_declined', holdReleased: true } }],
  PAYMENT_METHOD_REQUIRED: NONE,
  PAYMENT_NOT_CONFIGURED: NONE,
  PAYMENT_PROVIDER_NOT_CONFIGURED: NONE,
  PAYMENT_SETUP_CHANGED: NONE,
  PAYMENT_WEBHOOK_EXISTS: [{ endpoints: [], otherEndpoints: [] }],
  QR_SCAN_REQUIRED: NONE,
  RECAPTCHA_FAILED: NONE,
  RECAPTCHA_REQUIRED: NONE,
  RESERVATION_BUFFER_ACTIVE: NONE,
  RESERVATION_CANCEL_FEE_CHANGED: [
    { details: { grossCents: 500, taxRate: 0.19, currency: 'EUR' } },
  ],
  RESERVATION_CHANGED: NONE,
  RESERVATION_CONFLICT: [{}, { details: { connector: 2 } }],
  RESERVATION_DURING_MAINTENANCE: NONE,
  RESERVATION_EXPIRES_TOO_SOON: NONE,
  RESERVATION_FEES_CHANGED: [
    {
      details: { termsKey: 'k', currency: 'EUR', reservationFee: null, cancellationFee: null },
    },
    {
      details: {
        termsKey: 'k',
        currency: 'EUR',
        reservationFee: {
          pricePerMinute: '0.10',
          taxBasis: 'net',
          taxRate: 0.19,
          maxGrossCents: 714,
        },
        cancellationFee: { grossCents: 500, taxRate: 0.19, windowMinutes: 30, dueNow: false },
      },
    },
  ],
  RESERVATION_STARTS_IN_PAST: NONE,
  RESERVATION_TOO_LONG: [{ details: { maxHours: 3 } }],
  RESERVATION_WINDOW_TOO_SHORT: NONE,
  ROLE_NOT_FOUND: NONE,
  SITE_LAYOUT_DESIGN_STALE: [
    { details: { revision: 4 } },
    { details: { revision: 4, unreadable: true } },
  ],
  SITE_SIMULATION_RUNNING: NONE,
  SITE_SIMULATION_UNAVAILABLE: [
    { details: { reason: 'no_driver_cards', cards: 0 } },
    { details: { reason: 'too_many_cars', evses: 4, cards: 2 } },
  ],
  STATION_BLOCKED: NONE,
  STATION_CREDENTIALS_ROUTE_REQUIRED: NONE,
  STATION_NO_FREE_CONNECTOR: NONE,
  STATION_OFFLINE: NONE,
  STATION_PENDING: NONE,
  STATION_REJECTED: HOLD,
  STATION_SECURITY_ROUTE_REQUIRED: NONE,
  STATION_TIMEOUT: HOLD,
  STATION_UNAVAILABLE: NONE,
  STORAGE_NOT_CONFIGURED: NONE,
  TRANSFORMER_FEEDS_PANEL: [{ field: 'phases', details: { panels: 'Panel 1, Panel 2' } }],
  UNIT_LOAD_BUDGET_KIND_MISMATCH: NONE,
  UNIT_LOAD_BUDGET_MIXED_UNIT: NONE,
  UNIT_LOAD_BUDGET_TOO_LOW: [{ field: 'fuseRatingA', details: { minimumA: 32, percent: 80 } }],
  UNIT_RATING_NEEDS_EVSE_VALUES: [{ details: { evses: ['1', '2'] } }],
  WEAK_PASSWORD: [{ missing: ['minLength'] }],
  WEBAUTHN_CHALLENGE_EXPIRED: NONE,
  WEBAUTHN_VERIFICATION_FAILED: NONE,
};

const PROBLEMS: Extra[] = [{ details: { problems: ['too_many_lines'] } }];
const ROLE_SCOPE: Extra[] = [{ details: { field: 'roleId' } }];
const GUEST_HOLD: Record<string, Extra[]> = {
  CONNECTOR_RESERVED: MAYBE_HOLD,
  EVSE_IN_USE: MAYBE_HOLD,
  GUEST_START_CLOSED: MAYBE_HOLD,
  MAINTENANCE_ACTIVE: MAYBE_HOLD,
  PAYMENT_NOT_CONFIGURED: MAYBE_HOLD,
  PAYMENT_PROVIDER_NOT_CONFIGURED: MAYBE_HOLD,
  PAYMENT_SETUP_CHANGED: MAYBE_HOLD,
  RESERVATION_BUFFER_ACTIVE: MAYBE_HOLD,
  STATION_UNAVAILABLE: MAYBE_HOLD,
};
/** What a route sends with a code instead of the replies of SENT_WITH_CODE. */
const SENT_BY_ROUTE: Record<string, Record<string, Extra[]>> = {
  'POST /v1/users': { VALIDATION_ERROR: ROLE_SCOPE },
  'PATCH /v1/users/:id': { VALIDATION_ERROR: ROLE_SCOPE },
  'PUT /v1/users/:id/permissions': { VALIDATION_ERROR: ROLE_SCOPE },
  'PUT /v1/settings/ai/insights-scope': {
    VALIDATION_ERROR: [{ details: { ids: ['a', 'b'] } }],
  },
  'PUT /v1/invoice-templates/:id': { VALIDATION_ERROR: PROBLEMS },
  'POST /v1/invoice-templates/numbering-check': { VALIDATION_ERROR: PROBLEMS },
  'POST /v1/invoice-templates/preview-pdf': { VALIDATION_ERROR: PROBLEMS },
  'PATCH /v1/legal-documents/:key': { VALIDATION_ERROR: PROBLEMS },
  'POST /v1/legal-documents': { VALIDATION_ERROR: PROBLEMS },
  'POST /v1/legal-documents/:key/versions': {
    VALIDATION_ERROR: [
      ...PROBLEMS,
      {
        details: {
          problems: ['placeholders'],
          placeholders: [{ language: 'zh-TW', placeholders: ['company'] }],
        },
      },
    ],
  },
  'PUT /v1/sites/:id/layout-design': {
    VALIDATION_ERROR: [{ field: 'design', details: { reason: 'too_many', max: 20 } }],
  },
  'POST /v1/sites/:id/layout-design/floor-plans/upload-url': {
    VALIDATION_ERROR: [{ field: 'floorPlans', details: { cap: 20 } }],
  },
  'POST /v1/sites/:id/layout-design/floor-plans': {
    VALIDATION_ERROR: [{ field: 'floorPlans', details: { cap: 20 } }],
  },
  'POST /v1/portal/guest/start/:stationId/:evseId': GUEST_HOLD,
  'POST /v1/portal/guest/payment-details/:sessionToken': GUEST_HOLD,
};

/** The codes of the replies the app itself sends at a status, on any route. */
const APP_REPLY_CODES: Record<number, string> = { 429: 'RATE_LIMITED', 500: 'INTERNAL_ERROR' };

/** The replies to send through the schema of a route, each with its code. */
function knownReplies({ route, status, schema, requestFields }: ErrorRoute): Extra[] {
  const reply = (code: string, extra: Extra): Extra => ({ error: 'Refused', code, ...extra });
  const replies = codesOf(schema).flatMap((code) =>
    (SENT_BY_ROUTE[route]?.[code] ?? SENT_WITH_CODE[code] ?? NONE).map((extra) =>
      reply(code, extra),
    ),
  );
  const appCode = APP_REPLY_CODES[status];
  if (appCode != null) replies.push(reply(appCode, {}));
  if (status === 400) {
    // A request field may have the name of a key the typed details hold.
    const typed = propertyNames(schema.properties?.['details']);
    for (const key of typed.filter((name) => requestFields.has(name))) {
      replies.push(reply('VALIDATION_ERROR', { details: { [key]: 'must be valid' } }));
    }
  }
  return replies;
}

/** Sends the known replies through the serializer of each route; names what fails or changes. */
async function refusedKnownReplies(routes: ErrorRoute[]): Promise<string[]> {
  const probe = Fastify({ logger: false });
  probe.setErrorHandler((error: unknown, _request, reply) => {
    void reply.status(599).send((error as Error).message);
  });
  const sent = routes.map(knownReplies);
  routes.forEach(({ status, schema }, i) => {
    probe.post(
      `/probe/${String(i)}`,
      { schema: { response: { [status]: schema } } },
      (req, res) => {
        void res.status(status).send(sent[i]?.[Number(req.headers['x-reply'])]);
      },
    );
  });
  await probe.ready();
  const problems = new Set<string>();
  for (const [i, { route, status }] of routes.entries()) {
    for (const [index, body] of (sent[i] ?? []).entries()) {
      const res = await probe.inject({
        method: 'POST',
        url: `/probe/${String(i)}`,
        headers: { 'x-reply': String(index) },
      });
      const name = `${route} ${String(status)} ${JSON.stringify(body)}`;
      if (res.statusCode !== status) problems.add(`${name}: ${res.body}`);
      else if (!isDeepStrictEqual(res.json(), body)) problems.add(`${name}: sent as ${res.body}`);
    }
  }
  await probe.close();
  return [...problems];
}

describe('400 response schemas accept the validation error reply', () => {
  it('finds the registered routes with a 400 response schema', () => {
    expect(badRequestRoutes().length).toBeGreaterThan(100);
  });

  it('serializes VALIDATION_ERROR unchanged on every route', async () => {
    expect(await refusedValidationReplies(badRequestRoutes())).toEqual([]);
  }, 60_000);

  it('fails on a 400 schema whose own details are required', async () => {
    const { errorWith } = await import('../lib/response-schemas.js');
    const { z } = await import('zod');
    const strict = errorWith('Refused', ['LOAD_MIN_POWER_DC_ONLY'], {
      details: z.object({ minPowerKw: z.number() }),
    });
    const problems = await refusedValidationReplies([{ route: 'POST /strict', schema: strict }]);
    expect(problems.length).toBeGreaterThan(0);
  });
});

describe('error response schemas accept what each code really sends', () => {
  it('knows what every code of a status with typed details sends', () => {
    const unknown = errorRoutes()
      .filter(({ schema }) => schema.properties?.['details'] != null)
      .flatMap(({ route, status, schema }) =>
        codesOf(schema)
          .filter((code) => code !== 'VALIDATION_ERROR' && SENT_WITH_CODE[code] == null)
          .map((code) => `${route} ${String(status)} ${code}`),
      );
    expect(unknown).toEqual([]);
  });

  it('names only registered routes and listed codes', () => {
    const routes = new Set(errorRoutes().map(({ route }) => route));
    const codes = new Set(errorRoutes().flatMap(({ schema }) => codesOf(schema)));
    expect(Object.keys(SENT_BY_ROUTE).filter((route) => !routes.has(route))).toEqual([]);
    const named = [SENT_WITH_CODE, ...Object.values(SENT_BY_ROUTE)].flatMap(Object.keys);
    expect(named.filter((code) => !codes.has(code))).toEqual([]);
  });

  it('serializes every known reply unchanged on every route', async () => {
    expect(await refusedKnownReplies(errorRoutes())).toEqual([]);
  }, 60_000);

  it('fails on details that fit only one of the codes', async () => {
    const { errorWith } = await import('../lib/response-schemas.js');
    const { z } = await import('zod');
    const schema = errorWith('Conflict', ['RESERVATION_FEES_CHANGED', 'RESERVATION_CONFLICT'], {
      details: z.object({ termsKey: z.string() }).optional(),
    });
    const problems = await refusedKnownReplies([
      { route: 'POST /strict', status: 409, schema, requestFields: new Set() },
    ]);
    expect(problems.some((p) => p.includes('RESERVATION_CONFLICT'))).toBe(true);
  });
});
