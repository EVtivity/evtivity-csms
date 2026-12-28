// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const { siteExists, getUserSiteIds, found } = vi.hoisted(() => ({
  siteExists: vi.fn(),
  getUserSiteIds: vi.fn((_userId: string): Promise<string[] | null> => Promise.resolve(null)),
  // The rows the look-up of a station or a fleet answers.
  found: { rows: [] as { id: string }[] },
}));
vi.mock('../lib/site-exists.js', () => ({ siteExists }));
vi.mock('../lib/site-access.js', () => ({ getUserSiteIds }));
vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  const query = { from: () => query, where: () => query, limit: () => Promise.resolve(found.rows) };
  return { ...actual, db: { select: () => query } };
});

import {
  existingRecordHook,
  existingSiteHook,
  limitNumericIds,
  MAX_NUMERIC_ID,
} from '../lib/path-params.js';
import { zodSchema } from '../lib/zod-schema.js';

afterEach(() => {
  vi.clearAllMocks();
});

describe('numbers in the path of a route', () => {
  async function get(id: string): Promise<number> {
    const app = Fastify({ ajv: { customOptions: { coerceTypes: true } } });
    app.addHook('onRoute', limitNumericIds);
    const params = zodSchema(z.object({ id: z.coerce.number().int().min(1) }));
    app.get('/things/:id', { schema: { params } }, () => 'found');
    const { statusCode } = await app.inject(`/things/${id}`);
    await app.close();
    return statusCode;
  }

  it('takes the highest id a row can have and refuses the next one', async () => {
    expect(await get(String(MAX_NUMERIC_ID))).toBe(200);
    expect(await get(String(MAX_NUMERIC_ID + 1))).toBe(400);
  });

  it('refuses a text', async () => {
    expect(await get('abc')).toBe(400);
  });
});

describe('a route under a site', () => {
  async function get(url: string): Promise<{ status: number; code: string | undefined }> {
    const app = Fastify();
    await app.register(
      (v1) => {
        v1.addHook('onRequest', (request, _reply, done) => {
          request.user = { userId: 'usr_a', roleId: 'rol_a' };
          done();
        });
        v1.addHook('preHandler', existingSiteHook);
        for (const path of ['/sites/:id/sessions', '/sites/:siteId/panels', '/sites/export']) {
          v1.get(path, () => ({ code: 'ran' }));
        }
        v1.get('/stations/:id', () => ({ code: 'ran' }));
      },
      { prefix: '/v1' },
    );
    const response = await app.inject(url);
    await app.close();
    return { status: response.statusCode, code: response.json<{ code?: string }>().code };
  }

  it.each(['/v1/sites/sit_a/sessions', '/v1/sites/sit_a/panels'])(
    'answers 404 for an unknown site: %s',
    async (url) => {
      siteExists.mockResolvedValue(false);
      expect(await get(url)).toEqual({ status: 404, code: 'SITE_NOT_FOUND' });
      expect(siteExists).toHaveBeenCalledWith('sit_a');
    },
  );

  it('gives a site of others the answer of an unknown one', async () => {
    siteExists.mockResolvedValue(true);
    getUserSiteIds.mockResolvedValue(['sit_b']);
    const foreign = await get('/v1/sites/sit_a/panels');
    siteExists.mockResolvedValue(false);
    getUserSiteIds.mockResolvedValue(null);
    expect(foreign).toEqual(await get('/v1/sites/sit_a/panels'));
    siteExists.mockResolvedValue(true);
    getUserSiteIds.mockResolvedValueOnce(['sit_a']);
    expect(await get('/v1/sites/sit_a/panels')).toEqual({ status: 200, code: 'ran' });
  });

  it('runs for a site that exists', async () => {
    siteExists.mockResolvedValue(true);
    expect(await get('/v1/sites/sit_a/sessions')).toEqual({ status: 200, code: 'ran' });
  });

  it.each(['/v1/sites/export', '/v1/stations/sta_a'])(
    'does not read a site for %s',
    async (url) => {
      expect((await get(url)).code).toBe('ran');
      expect(siteExists).not.toHaveBeenCalled();
    },
  );
});

describe('a read under a station or a fleet', () => {
  async function call(method: 'GET' | 'POST', url: string): Promise<string | undefined> {
    const app = Fastify();
    app.addHook('preHandler', existingRecordHook);
    for (const path of ['/stations/:id/metrics', '/fleets/:id/metrics', '/drivers/:id/tokens']) {
      app.get(path, () => ({ code: 'ran' }));
      app.post(path, () => ({ code: 'ran' }));
    }
    const response = await app.inject({ method, url });
    await app.close();
    return response.json<{ code?: string }>().code;
  }

  it('answers 404 for an unknown one, never the zeros of an empty one', async () => {
    found.rows = [];
    expect(await call('GET', '/stations/sta_a/metrics')).toBe('STATION_NOT_FOUND');
    expect(await call('GET', '/fleets/flt_a/metrics')).toBe('FLEET_NOT_FOUND');
  });

  it('runs for one that exists, for a write and for any other route', async () => {
    found.rows = [];
    expect(await call('POST', '/stations/sta_a/metrics')).toBe('ran');
    expect(await call('GET', '/drivers/drv_a/tokens')).toBe('ran');
    found.rows = [{ id: 'sta_a' }];
    expect(await call('GET', '/stations/sta_a/metrics')).toBe('ran');
  });
});
