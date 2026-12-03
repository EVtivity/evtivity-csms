// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { PreviewError, useLivePdf } from '../use-live-pdf';
import type { LivePdfRequest } from '../use-live-pdf';

const request = (n: number): LivePdfRequest => ({
  document: { n },
  language: 'en',
  sample: 'driver',
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function flush(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('useLivePdf', () => {
  it('renders 800 ms after the last change, only the latest draft', async () => {
    const fetcher = vi.fn<(r: LivePdfRequest) => Promise<Uint8Array>>(() =>
      Promise.resolve(new Uint8Array([1])),
    );
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    expect(result.current.isUpdating).toBe(true);
    await flush(500);
    rerender({ r: request(2) });
    await flush(500);
    expect(fetcher).not.toHaveBeenCalled();
    await flush(300);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toEqual(request(2));
    expect(result.current.pdf).toEqual(new Uint8Array([1]));
    expect(result.current.isUpdating).toBe(false);
  });

  it('aborts the request in flight when the draft changes', async () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn(
      (_r: LivePdfRequest, signal: AbortSignal) =>
        new Promise<Uint8Array>((resolve) => {
          signals.push(signal);
          setTimeout(() => {
            resolve(new Uint8Array([signals.length]));
          }, 1000);
        }),
    );
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    await flush(900);
    rerender({ r: request(2) });
    expect(signals[0]?.aborted).toBe(true);
    await flush(2000);
    expect(result.current.pdf).toEqual(new Uint8Array([2]));
  });

  it('keeps the last good PDF and shows the error of a failed render', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<Uint8Array>>()
      .mockResolvedValueOnce(new Uint8Array([7]))
      .mockRejectedValueOnce(new PreviewError(400, { code: 'VALIDATION_ERROR' }, null));
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    await flush(800);
    rerender({ r: request(2) });
    await flush(800);
    expect(result.current.pdf).toEqual(new Uint8Array([7]));
    expect(result.current.error).toBeInstanceOf(PreviewError);
    expect(result.current.isUpdating).toBe(false);
  });

  it('waits for Retry-After after a 429', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<Uint8Array>>()
      .mockRejectedValueOnce(new PreviewError(429, { code: 'RATE_LIMITED' }, 5))
      .mockResolvedValue(new Uint8Array([1]));
    const { rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    await flush(800);
    expect(fetcher).toHaveBeenCalledTimes(1);
    rerender({ r: request(2) });
    await flush(4000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await flush(1100);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('renders nothing for a null request', async () => {
    const fetcher = vi.fn();
    const { result } = renderHook(() => useLivePdf(null, { fetcher }));
    await flush(2000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current.isUpdating).toBe(false);
  });
});
