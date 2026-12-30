// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { PreviewError, fetchPreviewPdf, previewProblems, useLivePdf } from '../use-live-pdf';
import type { LivePdfRequest, PreviewPdf } from '../use-live-pdf';

function rendered(bytes: number[], problems: string[] = []): PreviewPdf {
  return { pdf: new Uint8Array(bytes), problems };
}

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
    const fetcher = vi.fn<(r: LivePdfRequest) => Promise<PreviewPdf>>(() =>
      Promise.resolve(rendered([1])),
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
        new Promise<PreviewPdf>((resolve) => {
          signals.push(signal);
          setTimeout(() => {
            resolve(rendered([signals.length]));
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

  it('keeps the last good PDF, clears its width problems and shows the error of a failed render', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockResolvedValueOnce(rendered([7], ['column_too_narrow:net']))
      .mockRejectedValueOnce(new PreviewError(400, { code: 'VALIDATION_ERROR' }, null));
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    await flush(800);
    rerender({ r: request(2) });
    await flush(800);
    expect(result.current.pdf).toEqual(new Uint8Array([7]));
    expect(result.current.problems).toEqual([]);
    expect(result.current.error).toBeInstanceOf(PreviewError);
    expect(result.current.isUpdating).toBe(false);
  });

  it('waits for Retry-After after a 429', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockRejectedValueOnce(new PreviewError(429, { code: 'RATE_LIMITED' }, 5))
      .mockResolvedValue(rendered([1]));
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

  it('sends the same request again by itself once the Retry-After of a 429 has passed', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockRejectedValueOnce(new PreviewError(429, { code: 'RATE_LIMITED' }, 5))
      .mockResolvedValue(rendered([3]));
    const { result } = renderHook(() => useLivePdf(request(1), { fetcher }));
    await flush(800);
    expect(result.current.error).toBeInstanceOf(PreviewError);
    expect(result.current.isUpdating).toBe(false);
    await flush(4900);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await flush(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[0]).toEqual(request(1));
    expect(result.current).toEqual({
      pdf: new Uint8Array([3]),
      problems: [],
      isUpdating: false,
      error: null,
    });
  });

  it('sends only the newer request after a 429, and none once the preview is closed', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockRejectedValue(new PreviewError(429, { code: 'RATE_LIMITED' }, 5));
    const { rerender, unmount } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    await flush(800);
    rerender({ r: request(2) });
    await flush(5100);
    expect(fetcher.mock.calls.map(([r]) => r)).toEqual([request(1), request(2)]);
    unmount();
    await flush(20_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('drops the render in flight and the older PDF when no invoice is picked yet', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockResolvedValueOnce(rendered([1]))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve(rendered([2]));
            }, 1000);
          }),
      );
    const initialProps: { r: LivePdfRequest | null } = { r: request(1) };
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps,
    });
    await flush(800);
    rerender({ r: request(2) });
    await flush(900);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.isUpdating).toBe(true);
    rerender({ r: null });
    const cleared = { pdf: null, problems: [], isUpdating: false, error: null };
    expect(result.current).toEqual(cleared);
    await flush(2000);
    expect(result.current).toEqual(cleared);
  });

  it('renders nothing for a null request', async () => {
    const fetcher = vi.fn();
    const { result } = renderHook(() => useLivePdf(null, { fetcher }));
    await flush(2000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current.isUpdating).toBe(false);
  });

  it('clears the width problems when the request turns null', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockResolvedValueOnce(rendered([1], ['column_too_narrow:net']));
    const initialProps: { r: LivePdfRequest | null } = { r: request(1) };
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps,
    });
    await flush(800);
    expect(result.current.problems).toEqual(['column_too_narrow:net']);
    rerender({ r: null });
    await flush(800);
    expect(result.current.problems).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('replaces the width problems with those of the next render', async () => {
    const fetcher = vi
      .fn<(r: LivePdfRequest, s: AbortSignal) => Promise<PreviewPdf>>()
      .mockResolvedValueOnce(rendered([1], ['column_too_narrow:net']))
      .mockResolvedValueOnce(rendered([2]));
    const { result, rerender } = renderHook(({ r }) => useLivePdf(r, { fetcher }), {
      initialProps: { r: request(1) },
    });
    expect(result.current.problems).toEqual([]);
    await flush(800);
    expect(result.current.problems).toEqual(['column_too_narrow:net']);
    rerender({ r: request(2) });
    await flush(800);
    expect(result.current.problems).toEqual([]);
  });
});

describe('previewProblems', () => {
  it('reads the comma separated codes of the header', () => {
    expect(previewProblems('column_too_narrow:net,column_too_narrow:custom')).toEqual([
      'column_too_narrow:net',
      'column_too_narrow:custom',
    ]);
    expect(previewProblems('')).toEqual([]);
    expect(previewProblems(null)).toEqual([]);
  });
});

describe('fetchPreviewPdf', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the PDF bytes with the width problems of the header', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(new Uint8Array([37, 80]), {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'x-invoice-template-problems': 'column_too_narrow:net',
          },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchPreviewPdf(request(1), new AbortController().signal);
    expect(result.pdf).toEqual(new Uint8Array([37, 80]));
    expect(result.problems).toEqual(['column_too_narrow:net']);
  });
});
