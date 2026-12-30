// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { INVOICE_PREVIEW_PROBLEMS_HEADER } from '@evtivity/lib/invoice-template-rules';
import { ApiError, refusedWrite, sessionFetch } from '@/lib/api';

/** What the preview route renders: a document on a sample or a real invoice. */
export interface LivePdfRequest {
  document: unknown;
  language: string;
  sample?: string;
  invoiceId?: string;
  letterheadSha256?: string | null;
  sourcesOverride?: Record<string, unknown>;
}

/** Wait after the last change before a render is asked for. */
export const LIVE_PDF_DEBOUNCE_MS = 800;

/** A refused preview: the status, the JSON body and the Retry-After of a 429. */
export class PreviewError extends ApiError {
  constructor(
    status: number,
    body: unknown,
    public retryAfterSeconds: number | null,
  ) {
    super(status, body);
    this.name = 'PreviewError';
  }
}

/** A rendered preview: the PDF bytes and the column width problems a save would refuse. */
export interface PreviewPdf {
  pdf: Uint8Array;
  problems: string[];
}

/** The codes of the preview problems header, empty when it is missing or empty. */
export function previewProblems(header: string | null): string[] {
  return (header ?? '')
    .split(',')
    .map((code) => code.trim())
    .filter((code) => code !== '');
}

/** POSTs the preview request and returns the PDF bytes with the width problems. */
export async function fetchPreviewPdf(
  request: LivePdfRequest,
  signal: AbortSignal,
): Promise<PreviewPdf> {
  const res = await sessionFetch('/v1/invoice-templates/preview-pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/pdf' },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok) {
    const { body } = await refusedWrite(res);
    const retryAfter = Number(res.headers.get('retry-after'));
    throw new PreviewError(
      res.status,
      body,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }
  return {
    pdf: new Uint8Array(await res.arrayBuffer()),
    problems: previewProblems(res.headers.get(INVOICE_PREVIEW_PROBLEMS_HEADER)),
  };
}

const NO_PROBLEMS: string[] = [];
/** The wait after a 429 that names no Retry-After. */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

export interface LivePdfState {
  /** The last PDF that rendered; kept while the next one renders or fails, null without a request. */
  pdf: Uint8Array | null;
  /**
   * The column width problems of the last PDF that rendered (`column_too_narrow:<key>`),
   * cleared when a render fails.
   */
  problems: string[];
  /** A newer request is waiting or in flight. */
  isUpdating: boolean;
  /** The last failure, cleared by the next success. */
  error: unknown;
}

const NOTHING_RENDERED: LivePdfState = {
  pdf: null,
  problems: NO_PROBLEMS,
  isUpdating: false,
  error: null,
};

interface Options {
  debounceMs?: number;
  fetcher?: (request: LivePdfRequest, signal: AbortSignal) => Promise<PreviewPdf>;
}

/**
 * Renders the request on the server 800 ms after its last change. A newer
 * request aborts the one in flight, so only the latest draft renders. The last
 * good PDF stays on screen. After a 429 the same request goes again by itself
 * once its Retry-After has passed, and a newer one waits as long. A null request
 * (no invoice picked yet) aborts the render and clears everything.
 */
export function useLivePdf(request: LivePdfRequest | null, options: Options = {}): LivePdfState {
  const debounceMs = options.debounceMs ?? LIVE_PDF_DEBOUNCE_MS;
  const fetcher = options.fetcher ?? fetchPreviewPdf;
  const [state, setState] = useState<LivePdfState>(NOTHING_RENDERED);
  const key = request == null ? null : JSON.stringify(request);
  const blockedUntil = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (key == null) {
      setState(NOTHING_RENDERED);
      return;
    }
    const body = JSON.parse(key) as LivePdfRequest;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const render = (): void => {
      setState((prev) => ({ ...prev, isUpdating: true }));
      fetcherRef
        .current(body, controller.signal)
        .then(({ pdf, problems }) => {
          if (controller.signal.aborted) return;
          setState({ pdf, problems, isUpdating: false, error: null });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof PreviewError && err.status === 429) {
            const wait = (err.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000;
            blockedUntil.current = Date.now() + wait;
            timer = setTimeout(render, wait);
          }
          setState((prev) => ({ ...prev, problems: NO_PROBLEMS, isUpdating: false, error: err }));
        });
    };
    setState((prev) => ({ ...prev, isUpdating: true }));
    timer = setTimeout(render, Math.max(debounceMs, blockedUntil.current - Date.now()));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, debounceMs]);

  return state;
}
