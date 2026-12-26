// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { db } from '@evtivity/database';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { HEALTH_CHECK_LIMIT_MS, healthRoutes } from '../routes/health.js';

vi.mock('@evtivity/database', () => ({
  db: { execute: vi.fn().mockResolvedValue([{ '?column?': 1 }]) },
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn().mockReturnValue({ ping: vi.fn().mockResolvedValue(true) }),
}));

describe('Health route', () => {
  it('GET /v1/health returns 200 with status ok', async () => {
    const app = Fastify();
    await app.register(healthRoutes);

    const response = await app.inject({
      method: 'GET',
      url: '/v1/health',
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    expect(body['status']).toBe('ok');
    expect(body).toHaveProperty('timestamp');
    expect(body['database']).toBe('ok');
    expect(body['redis']).toBe('ok');
  });

  it('GET /v1/version returns 200 with a non-empty version string', async () => {
    const app = Fastify();
    await app.register(healthRoutes);

    const response = await app.inject({
      method: 'GET',
      url: '/v1/version',
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    expect(typeof body['version']).toBe('string');
    expect((body['version'] as string).length).toBeGreaterThan(0);
  });

  describe('while a dependency does not answer', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function health(app: ReturnType<typeof Fastify>): Promise<Record<string, unknown>> {
      const reply = app.inject({ method: 'GET', url: '/v1/health' });
      await vi.advanceTimersByTimeAsync(HEALTH_CHECK_LIMIT_MS);
      const response = await reply;
      expect(response.statusCode).toBe(200);
      return JSON.parse(response.body) as Record<string, unknown>;
    }

    it('answers inside the 1 second of a Kubernetes probe, and asks the database once', async () => {
      expect(HEALTH_CHECK_LIMIT_MS).toBeLessThan(1000);
      const app = Fastify();
      await app.register(healthRoutes);
      await app.ready();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const execute = vi.mocked(db.execute);
      execute.mockClear();
      let answer: (value: never) => void = () => {};
      execute.mockReturnValueOnce(
        new Promise<never>((resolve) => {
          answer = resolve;
        }) as never,
      );

      expect(await health(app)).toMatchObject({
        status: 'degraded',
        database: 'error',
        redis: 'ok',
      });
      expect(await health(app)).toMatchObject({ database: 'error' });
      expect(execute).toHaveBeenCalledTimes(1);

      // It answers again: the next probe starts a new check.
      answer([] as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(await health(app)).toMatchObject({ status: 'ok', database: 'ok' });
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it('reports Redis as degraded when its ping hangs or fails', async () => {
      const app = Fastify();
      await app.register(healthRoutes);
      await app.ready();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.mocked(getPubSub).mockReturnValueOnce({
        ping: vi.fn().mockResolvedValue(false),
      } as never);
      expect(await health(app)).toMatchObject({
        status: 'degraded',
        database: 'ok',
        redis: 'error',
      });
      vi.mocked(getPubSub).mockReturnValueOnce({
        ping: () => new Promise<boolean>(() => {}),
      } as never);
      expect(await health(app)).toMatchObject({
        status: 'degraded',
        database: 'ok',
        redis: 'error',
      });
    });
  });
});
