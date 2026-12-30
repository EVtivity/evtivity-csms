// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, postMock, toastMock, storage } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  toastMock: vi.fn(),
  storage: { enabled: true },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock, patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => p === 'stations:write',
    useHasAllSiteAccess: () => false,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({ flags: { fileStorageEnabled: storage.enabled } }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { StationImages } from '../StationImages';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getMock.mockReset();
  postMock.mockReset();
  toastMock.mockReset();
  storage.enabled = true;
});

async function renderImages(): Promise<HTMLInputElement> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}>
      <StationImages stationId="sta_1" />
    </QueryClientProvider>,
  );
  // The file input appears once the image list has loaded.
  return waitFor(() => {
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no file input');
    return input;
  });
}

describe('StationImages details', () => {
  it('names the switch that shows a picture to drivers', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/images')
          ? [
              {
                id: 1,
                stationId: 'sta_1',
                fileName: 'front.png',
                contentType: 'image/png',
                caption: null,
                tags: [],
                isDriverVisible: false,
                isMainImage: false,
                sortOrder: 0,
                uploadedBy: null,
                createdAt: '2026-12-01T00:00:00Z',
              },
            ]
          : { downloadUrl: 'https://s3.example.com/front.png' },
      ),
    );
    await renderImages();
    fireEvent.click(await screen.findByAltText('front.png'));
    expect(await screen.findByRole('switch', { name: 'stations.driverVisible' })).toBeTruthy();
  });
});

describe('StationImages, a picture somebody else deleted', () => {
  it('says so and shows no picture until a person chooses one', async () => {
    const image = (id: number, fileName: string): Record<string, unknown> => ({
      id,
      stationId: 'sta_1',
      fileName,
      contentType: 'image/png',
      caption: null,
      tags: [],
      isDriverVisible: false,
      isMainImage: false,
      sortOrder: id,
      uploadedBy: null,
      createdAt: '2026-12-01T00:00:00Z',
    });
    let list = [image(1, 'front.png'), image(2, 'side.png')];
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/images') ? list : { downloadUrl: 'https://s3.example.com/a.png' },
      ),
    );
    postMock.mockRejectedValue(new ApiError(404, { error: 'gone', code: 'IMAGE_NOT_FOUND' }));
    await renderImages();
    const setMain = await screen.findByRole('button', { name: /stations.setAsMain/ });
    list = [image(2, 'side.png')];
    fireEvent.click(setMain);
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'stations.imageGone', variant: 'warning' }),
      );
    });
    expect(postMock).toHaveBeenCalledWith('/v1/stations/sta_1/images/1/set-main', {});
    // The neighbor is not in its place: nothing there can be changed by mistake.
    expect(await screen.findByText('stations.chooseImage')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /stations.setAsMain/ })).toBeNull();
    fireEvent.click(await screen.findByAltText('side.png'));
    expect(await screen.findByRole('button', { name: /stations.setAsMain/ })).toBeTruthy();
    expect(screen.queryByText('stations.chooseImage')).toBeNull();
  });
});

describe('StationImages upload', () => {
  it('offers raster images only', async () => {
    getMock.mockResolvedValue([]);
    const input = await renderImages();
    await waitFor(() => {
      expect(getMock).toHaveBeenCalled();
    });
    expect(input.accept).toBe('image/png,image/jpeg,image/webp');
  });

  it.each([
    ['an SVG', new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' })],
    [
      'a picture over 10 MB',
      Object.defineProperty(new File(['x'], 'b.png', { type: 'image/png' }), 'size', {
        value: 10 * 1024 * 1024 + 1,
      }),
    ],
  ])('names the formats and the limit for %s and uploads nothing', async (_name, file) => {
    getMock.mockResolvedValue([]);
    const input = await renderImages();
    expect(screen.getAllByText(/stations\.imageFormats/).length).toBeGreaterThan(0);
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'stations.imageFormats' }),
      );
    });
    expect(postMock).not.toHaveBeenCalled();
  });

  it('posts the file with the presigned form fields, then confirms the quarantine key', async () => {
    getMock.mockResolvedValue([]);
    postMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/upload-url')
          ? {
              uploadUrl: 'https://s3.example.com/bucket',
              fields: { key: 'ai-uploads/quarantine/stations/sta_1/u/photo.png', Policy: 'p' },
              s3Key: 'ai-uploads/quarantine/stations/sta_1/u/photo.png',
              s3Bucket: 'bucket',
            }
          : { id: 1 },
      ),
    );
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const input = await renderImages();
    const file = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/stations/sta_1/images', expect.anything());
    });
    const [target, init] = fetchMock.mock.calls[0] as [string, { method: string; body: FormData }];
    expect(target).toBe('https://s3.example.com/bucket');
    expect(init.method).toBe('POST');
    expect([...init.body.keys()]).toEqual(['key', 'Policy', 'file']);
    expect(postMock).toHaveBeenCalledWith('/v1/stations/sta_1/images', {
      fileName: 'photo.png',
      fileSize: 3,
      contentType: 'image/png',
      s3Key: 'ai-uploads/quarantine/stations/sta_1/u/photo.png',
      s3Bucket: 'bucket',
    });
  });

  it('opens the storage dialog instead of the file chooser while file storage is off', async () => {
    storage.enabled = false;
    getMock.mockResolvedValue([]);
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click');
    await renderImages();
    fireEvent.click(await screen.findByRole('button', { name: /stations.uploadImages/ }));
    expect(screen.getByRole('dialog', { name: 'storageUnavailable.title' })).toBeDefined();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('opens the storage dialog, not a toast, when the upload answers STORAGE_NOT_CONFIGURED', async () => {
    getMock.mockResolvedValue([]);
    postMock.mockRejectedValue(
      new ApiError(400, { error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' }),
    );
    const input = await renderImages();
    const file = new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByRole('dialog', { name: 'storageUnavailable.title' })).toBeDefined();
    expect(toastMock).not.toHaveBeenCalled();
  });
});
