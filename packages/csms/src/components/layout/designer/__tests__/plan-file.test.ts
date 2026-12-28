// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A picture the server would find too large is made smaller in the browser.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PLAN_PICTURE_BYTES, readPlanImage } from '../plan-file';

vi.mock('@/components/invoice-template/pdfjs-loader', () => ({}));

const bytes = (size: number, type: string): Blob => {
  const blob = new Blob(['x'], { type });
  Object.defineProperty(blob, 'size', { value: size });
  return blob;
};
let pngSize = 0;

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', () =>
    Promise.resolve({ width: 4000, height: 3000, close: () => undefined }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => {
    done(bytes(type === 'image/jpeg' ? 5_000_000 : pngSize, type ?? 'image/png'));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('readPlanImage', () => {
  it('keeps a file the server takes as it is', async () => {
    const file = bytes(MAX_PLAN_PICTURE_BYTES, 'image/png');
    expect((await readPlanImage(file)).blob).toBe(file);
  });

  it('writes a larger one again: as PNG where that fits, else as JPEG', async () => {
    const file = bytes(MAX_PLAN_PICTURE_BYTES + 1, 'image/png');
    pngSize = MAX_PLAN_PICTURE_BYTES;
    expect((await readPlanImage(file)).blob.type).toBe('image/png');
    pngSize = MAX_PLAN_PICTURE_BYTES + 1;
    const made = await readPlanImage(file);
    expect(made).toMatchObject({ widthPx: 4000, heightPx: 3000 });
    expect(made.blob.type).toBe('image/jpeg');
    expect(made.blob.size).toBeLessThan(MAX_PLAN_PICTURE_BYTES);
  });
});
