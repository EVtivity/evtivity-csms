// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A floor plan the server cannot keep is refused when it is chosen, with the
// reason, and never becomes part of the drawing.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { ApiError } from '@/lib/api';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';
import { memoryStorage } from '../draft-store';
import * as planStore from '../plan-store';
import { useFloorPlan } from '../use-floor-plan';

const post = vi.hoisted(() => vi.fn());
const picture = vi.hoisted(() => ({ max: 25 * 1024 * 1024, size: 1 }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ query: vi.fn() }),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      public body: { code: string; field?: string; details?: unknown; error?: string },
    ) {
      super('refused');
    }
  }
  return {
    ApiError,
    api: { post, get: vi.fn() },
    getApiErrorCode: (err: unknown) => (err instanceof ApiError ? err.body.code : null),
  };
});
vi.mock('../plan-file', () => ({
  MAX_PLAN_FILE_BYTES: 1e9,
  MAX_PLAN_PICTURE_BYTES: picture.max,
  planFileKind: () => 'image',
  readPlanImage: () => {
    const blob = new Blob(['x'], { type: 'image/png' });
    Object.defineProperty(blob, 'size', { value: picture.size });
    return Promise.resolve({ blob, widthPx: 4, heightPx: 3 });
  },
  openPlanPdf: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

const floor = {
  id: 'ground',
  name: 'Ground',
  level: 0,
  facingDeg: 0,
  elements: [],
  equipment: [],
  evseSpaces: [],
  plan: null,
} as DesignFloor;

async function choose(floorThere = true) {
  const changeFloor = vi.fn(() => floorThere);
  const notify = vi.fn();
  const storage = memoryStorage();
  const { result } = renderHook(() =>
    useFloorPlan({
      siteId: 'sit_1',
      storage,
      api: null,
      floor,
      changeFloor,
      canvasMiddle: () => null,
      notify,
    }),
  );
  await act(() => result.current.importPlan(new File(['x'], 'plan.png'), null));
  return { changeFloor, notify, storage };
}

describe('choosing a floor plan', () => {
  it('refuses it when file storage is not set up', async () => {
    post.mockRejectedValue(new ApiError(400, { code: 'STORAGE_NOT_CONFIGURED' }));
    const { changeFloor, notify } = await choose();
    expect(changeFloor).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('layoutDesigner.notice.planNoStorage');
  });

  it.each([
    [
      'the site keeps its most pictures',
      { field: 'floorPlans', details: { cap: 20 }, error: 'A site keeps at most 20' },
      'layoutDesigner.notice.planCap',
    ],
    ['anything else', { error: 'Validation error' }, 'layoutDesigner.notice.planRefused'],
  ])('says in the words of the page why: %s', async (_why, body, text) => {
    post.mockRejectedValue(new ApiError(400, { code: 'VALIDATION_ERROR', ...body }));
    const { changeFloor, notify } = await choose();
    expect(changeFloor).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(text);
  });

  it('refuses a picture too large for the server without asking it', async () => {
    picture.size = picture.max + 1;
    const { changeFloor, notify } = await choose();
    picture.size = 1;
    expect(notify).toHaveBeenCalledWith('layoutDesigner.notice.planPictureTooLarge');
    expect(changeFloor).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('shows the outline of a plan whose picture cannot be had', async () => {
    const plan = { imageKey: 'plan_gone', widthPx: 4, heightPx: 3, opacity: 1, locked: true };
    const notify = vi.fn();
    const storage = memoryStorage();
    const lost = { ...floor, plan: { ...plan, calibration: null } };
    const { result } = renderHook(() =>
      useFloorPlan({
        siteId: 'sit_1',
        storage,
        api: null,
        floor: lost,
        changeFloor: vi.fn(),
        canvasMiddle: () => null,
        notify,
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toMatchObject({ planShown: false, planLost: true });
    expect(notify).toHaveBeenCalledWith('layoutDesigner.notice.planMissing');
  });

  it('places it when the server takes it', async () => {
    post.mockResolvedValue({});
    const { changeFloor } = await choose();
    expect(changeFloor).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      '/v1/sites/sit_1/layout-design/floor-plans/upload-url',
      expect.objectContaining({ contentType: 'image/png' }),
    );
  });

  it('keeps nothing of it when its floor was deleted while the server checked it', async () => {
    post.mockResolvedValue({});
    const set = vi.spyOn(planStore, 'savePlanImage');
    const { notify, storage } = await choose(false);
    expect(notify).not.toHaveBeenCalled();
    const key = set.mock.calls[0]?.[1] ?? '';
    expect(key).not.toBe('');
    expect(await storage.get(`plan:${key}`)).toBeUndefined();
  });
});
