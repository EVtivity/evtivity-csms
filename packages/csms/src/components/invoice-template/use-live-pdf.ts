// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { INVOICE_PREVIEW_PROBLEMS_HEADER } from '@evtivity/lib/invoice-template-rules';
import { API_BASE_URL } from '@/lib/config';
import { ApiError } from '@/lib/api';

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

function csrfToken(): string | null {
  const match = /(?:^|;\s*)csms_csrf=([^;]*)/.exec(document.cookie);
  return match?.[1] ?? null;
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
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/pdf',
  };
  const csrf = csrfToken();
  if (csrf != null) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(`${API_BASE_URL}/v1/invoice-templates/preview-pdf`, {
    method: 'POST',
    headers,
    body: JSON.stringify(request),
    credentials: 'include',
    signal,
  });
  if (!res.ok) {
    const body: unknown = await (res.json() as Promise<unknown>).catch(() => null);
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

export interface LivePdfState {
  /** The last PDF that rendered; kept on screen while the next one renders or fails. */
  pdf: Uint8Array | null;
  /**
   * The column width problems of the last PDF that rendered (`column_too_narrow:<key>`),
   * cleared when a render fails or the request is null.
   */
  problems: string[];
  /** A newer request is waiting or in flight. */
  isUpdating: boolean;
  /** The last failure, cleared by the next success. */
  error: unknown;
}

interface Options {
  debounceMs?: number;
  fetcher?: (request: LivePdfRequest, signal: AbortSignal) => Promise<PreviewPdf>;
}

/**
 * Renders the request on the server 800 ms after its last change. A newer
 * request aborts the one in flight, so only the latest draft renders. The last
 * good PDF stays on screen; a 429 waits for its Retry-After before the next
 * request. A null request renders nothing.
 */
export function useLivePdf(request: LivePdfRequest | null, options: Options = {}): LivePdfState {
  const debounceMs = options.debounceMs ?? LIVE_PDF_DEBOUNCE_MS;
  const fetcher = options.fetcher ?? fetchPreviewPdf;
  const [state, setState] = useState<LivePdfState>({
    pdf: null,
    problems: NO_PROBLEMS,
    isUpdating: false,
    error: null,
  });
  const key = request == null ? null : JSON.stringify(request);
  const blockedUntil = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (key == null) {
      setState((prev) => (prev.problems.length === 0 ? prev : { ...prev, problems: NO_PROBLEMS }));
      return;
    }
    const body = JSON.parse(key) as LivePdfRequest;
    const controller = new AbortController();
    setState((prev) => ({ ...prev, isUpdating: true }));
    const wait = Math.max(debounceMs, blockedUntil.current - Date.now());
    const timer = setTimeout(() => {
      fetcherRef
        .current(body, controller.signal)
        .then(({ pdf, problems }) => {
          if (controller.signal.aborted) return;
          setState({ pdf, problems, isUpdating: false, error: null });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof PreviewError && err.status === 429) {
            blockedUntil.current = Date.now() + (err.retryAfterSeconds ?? 60) * 1000;
          }
          setState((prev) => ({ ...prev, problems: NO_PROBLEMS, isUpdating: false, error: err }));
        });
    }, wait);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, debounceMs]);

  return state;
}
