// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A floor plan the server cannot keep is refused when it is chosen, with the
// reason, and never becomes part of the drawing.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { ApiError } from '@/lib/api';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';
import { memoryStorage } from '../draft-store';
import { useFloorPlan } from '../use-floor-plan';

const post = vi.hoisted(() => vi.fn());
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
      public body: { code: string },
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
  planFileKind: () => 'image',
  readPlanImage: () =>
    Promise.resolve({ blob: new Blob(['x'], { type: 'image/png' }), widthPx: 4, heightPx: 3 }),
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

async function choose() {
  const commitFloor = vi.fn();
  const notify = vi.fn();
  const storage = memoryStorage();
  const { result } = renderHook(() =>
    useFloorPlan({
      siteId: 'sit_1',
      storage,
      api: null,
      floor,
      commitFloor,
      canvasMiddle: () => null,
      notify,
    }),
  );
  await act(() => result.current.importPlan(new File(['x'], 'plan.png'), null));
  return { commitFloor, notify };
}

describe('choosing a floor plan', () => {
  it('refuses it when file storage is not set up', async () => {
    post.mockRejectedValue(new ApiError(400, { code: 'STORAGE_NOT_CONFIGURED' }));
    const { commitFloor, notify } = await choose();
    expect(commitFloor).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('layoutDesigner.notice.planNoStorage');
  });

  it('places it when the server takes it', async () => {
    post.mockResolvedValue({});
    const { commitFloor } = await choose();
    expect(commitFloor).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      '/v1/sites/sit_1/layout-design/floor-plans/upload-url',
      expect.objectContaining({ contentType: 'image/png' }),
    );
  });
});
