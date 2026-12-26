// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';

const { getMock, putMock, postMock, sendMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
  postMock: vi.fn(),
  sendMock: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, put: putMock, post: postMock, patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@evtivity/lib/storage-upload', () => ({ sendStorageUpload: sendMock }));

import {
  FloorPlanUploadError,
  fetchSiteLayoutDesign,
  floorPlanBlob,
  floorPlanBlobKey,
  saveSiteLayoutDesign,
  siteLayoutDesignKey,
  uploadFloorPlan,
} from '../design-api';

afterEach(() => {
  vi.clearAllMocks();
});

describe('site layout design API', () => {
  it('keys the design under the site', () => {
    expect(siteLayoutDesignKey('sit_1')).toEqual(['sites', 'sit_1', 'layout-design']);
    expect(floorPlanBlobKey('sit_1', 'p1')).toEqual([
      'sites',
      'sit_1',
      'layout-design',
      'floor-plans',
      'p1',
    ]);
  });

  it('loads the design of a site', async () => {
    const reply = { revision: 0, document: null, updatedAt: null, updatedBy: null };
    getMock.mockResolvedValueOnce(reply);
    await expect(fetchSiteLayoutDesign('sit_1')).resolves.toBe(reply);
    expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_1/layout-design');
  });

  it('saves the design with the revision it was loaded at', async () => {
    putMock.mockResolvedValueOnce({ revision: 4, updatedAt: '2026-12-17T10:00:00Z' });
    const document = { v: 1 as const, floors: [] };
    await expect(saveSiteLayoutDesign('sit_1', 3, document)).resolves.toEqual({
      revision: 4,
      updatedAt: '2026-12-17T10:00:00Z',
    });
    expect(putMock).toHaveBeenCalledWith('/v1/sites/sit_1/layout-design', {
      revision: 3,
      document,
    });
  });

  it('uploads a floor plan picture and confirms it', async () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    const ticket = { uploadUrl: 'https://s3/x', fields: {}, s3Key: 'q/key', s3Bucket: 'b' };
    postMock.mockResolvedValueOnce(ticket).mockResolvedValueOnce({ id: 'plan-uuid' });
    sendMock.mockResolvedValueOnce({ ok: true, status: 204 });
    await expect(uploadFloorPlan('sit_1', blob, 'floor-plan.png')).resolves.toBe('plan-uuid');
    const declared = { fileName: 'floor-plan.png', contentType: 'image/png', fileSize: 3 };
    expect(postMock).toHaveBeenNthCalledWith(
      1,
      '/v1/sites/sit_1/layout-design/floor-plans/upload-url',
      declared,
    );
    expect(sendMock).toHaveBeenCalledWith(ticket, blob);
    expect(postMock).toHaveBeenNthCalledWith(2, '/v1/sites/sit_1/layout-design/floor-plans', {
      ...declared,
      s3Key: 'q/key',
      s3Bucket: 'b',
    });
  });

  it('does not confirm a picture storage refused', async () => {
    postMock.mockResolvedValueOnce({ uploadUrl: 'u', fields: {}, s3Key: 'k', s3Bucket: 'b' });
    sendMock.mockResolvedValueOnce({ ok: false, status: 403 });
    await expect(
      uploadFloorPlan('sit_1', new Blob(['x'], { type: 'image/png' }), 'f.png'),
    ).rejects.toBeInstanceOf(FloorPlanUploadError);
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('reads a stored picture through its download URL', async () => {
    getMock.mockResolvedValueOnce({ downloadUrl: 'https://s3/plan' });
    const picture = new Blob(['img']);
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(picture) });
    await expect(floorPlanBlob('sit_1', 'p1', fetchImpl as unknown as typeof fetch)).resolves.toBe(
      picture,
    );
    expect(getMock).toHaveBeenCalledWith(
      '/v1/sites/sit_1/layout-design/floor-plans/p1/download-url',
    );
    expect(fetchImpl).toHaveBeenCalledWith('https://s3/plan');
  });

  it('fails when the picture download fails', async () => {
    getMock.mockResolvedValueOnce({ downloadUrl: 'https://s3/plan' });
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 403 });
    await expect(
      floorPlanBlob('sit_1', 'p1', fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow('403');
  });
});
