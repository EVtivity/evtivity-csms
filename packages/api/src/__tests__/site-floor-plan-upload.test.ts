// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import sharp from 'sharp';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../lib/config.js', () => ({
  config: { SETTINGS_ENCRYPTION_KEY: 'test-encryption-key' },
}));

vi.mock('@evtivity/services/storage', () => ({
  loadObjectStorage: vi.fn(),
  clearObjectStorageCache: vi.fn(),
  UPLOAD_URL_EXPIRES_SECONDS: 300,
}));

import { QUARANTINE_PREFIX, buildSiteFloorPlanQuarantineKey } from '../services/storage.service.js';
import type { ObjectStorage } from '../services/storage.service.js';
import { WorkGateTimeoutError } from '../lib/work-gate.js';
import {
  deleteSiteFloorPlanObjects,
  finalizeSiteFloorPlan,
  parseSiteFloorPlanQuarantineKey,
} from '../services/site-floor-plan-upload.js';

const FILE = '11111111-2222-4333-8444-555555555555';

describe('site floor plan quarantine keys', () => {
  // Unconfirmed uploads are removed by the storage lifecycle rule on this prefix
  // (1 day; CDK bucket rule, Helm README for self-managed S3).
  it('puts every upload under the AI uploads quarantine prefix', () => {
    expect(QUARANTINE_PREFIX).toBe('ai-uploads/quarantine/');
    const key = buildSiteFloorPlanQuarantineKey('sit_000000000001', FILE, 'plan.png');
    expect(key.startsWith('ai-uploads/quarantine/')).toBe(true);
    expect(key).toBe(`ai-uploads/quarantine/sites/sit_000000000001/floor-plans/${FILE}/plan.png`);
    expect(parseSiteFloorPlanQuarantineKey('sit_000000000001', key)).toEqual({
      fileId: FILE,
      fileName: 'plan.png',
    });
  });
});

describe('finalizeSiteFloorPlan', () => {
  const SITE = 'sit_000000000001';
  const log = { info: vi.fn(), warn: vi.fn() } as never;

  /** A storage whose downloads wait for `release`, and how many pictures are worked on. */
  async function slowStorage() {
    const bytes = await sharp({
      create: { width: 4, height: 4, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    const state = { active: 0, most: 0, stored: [] as string[], deleted: [] as string[] };
    const waiting: Array<() => void> = [];
    const storage = {
      bucket: 'bucket',
      readObject: async () => {
        state.active += 1;
        state.most = Math.max(state.most, state.active);
        await new Promise<void>((resolve) => waiting.push(resolve));
        return { status: 'ok', bytes, contentType: 'image/png' };
      },
      putObject: async (_bucket: string, key: string) => {
        state.stored.push(key);
        state.active -= 1;
      },
      deleteObject: async (_bucket: string, key: string) => {
        state.deleted.push(key);
      },
    } as unknown as ObjectStorage;
    const finalize = (n: number) => {
      const fileId = `${String(n)}1111111-2222-4333-8444-555555555555`;
      const s3Key = buildSiteFloorPlanQuarantineKey(SITE, fileId, 'plan.png');
      const declared = { fileName: 'plan.png', contentType: 'image/png', fileSize: bytes.length };
      const quarantine = { s3Key, fileId, fileName: 'plan.png' };
      return finalizeSiteFloorPlan(storage, quarantine, SITE, declared as never, log);
    };
    return { state, waiting, finalize };
  }

  it('processes five pictures two at a time, in the order they came', async () => {
    const { state, waiting, finalize } = await slowStorage();
    const all = Promise.all([1, 2, 3, 4, 5].map(finalize));
    for (let done = 0; done < 5; done++) {
      await vi.waitFor(() => {
        expect(waiting).toHaveLength(Math.min(2, 5 - done));
      });
      waiting.shift()?.();
      await vi.waitFor(() => {
        expect(state.stored).toHaveLength(done + 1);
      });
    }
    await all;
    expect(state.most).toBe(2);
    expect(state.stored.map((key) => key.split('/').at(-1)?.[0])).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
  });

  it('refuses one that waited 30 seconds, whose upload stays unread', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { state, waiting, finalize } = await slowStorage();
      const running = [finalize(1), finalize(2)];
      const late = expect(finalize(3)).rejects.toBeInstanceOf(WorkGateTimeoutError);
      await vi.advanceTimersByTimeAsync(30_000);
      await late;
      expect(state.active).toBe(2);
      expect(state.deleted).toEqual([]);
      for (const release of waiting) release();
      await Promise.all(running);
      // Sent again, it gets its turn.
      const again = finalize(3);
      waiting.at(-1)?.();
      expect((await again).s3Key).toContain('31111111');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('deleteSiteFloorPlanObjects', () => {
  const objects = [
    { s3Key: 'sites/s/floor-plans/a-plan.png', s3Bucket: 'b1' },
    { s3Key: 'sites/s/floor-plans/b-plan.png', s3Bucket: 'b2' },
  ];

  it('deletes each object in its own bucket and goes on after a failure', async () => {
    const deleteObject = vi
      .fn()
      .mockRejectedValueOnce(new Error('S3 down'))
      .mockResolvedValueOnce(undefined);
    const log = { warn: vi.fn() };
    await deleteSiteFloorPlanObjects(objects, log, () =>
      Promise.resolve({ deleteObject } as unknown as ObjectStorage),
    );
    expect(deleteObject.mock.calls).toEqual([
      ['b1', 'sites/s/floor-plans/a-plan.png'],
      ['b2', 'sites/s/floor-plans/b-plan.png'],
    ]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({ key: 'sites/s/floor-plans/a-plan.png' });
  });

  it('logs the keys and deletes nothing without storage', async () => {
    const log = { warn: vi.fn() };
    await deleteSiteFloorPlanObjects(objects, log, () => Promise.resolve(null));
    expect(log.warn.mock.calls[0]?.[0]).toEqual({
      keys: ['sites/s/floor-plans/a-plan.png', 'sites/s/floor-plans/b-plan.png'],
    });
  });

  it('logs when storage fails to load', async () => {
    const log = { warn: vi.fn() };
    await deleteSiteFloorPlanObjects(objects, log, () => Promise.reject(new Error('settings')));
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('loads no storage for nothing to delete', async () => {
    const storageOf = vi.fn();
    await deleteSiteFloorPlanObjects([], { warn: vi.fn() }, storageOf);
    expect(storageOf).not.toHaveBeenCalled();
  });
});
