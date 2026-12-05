// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

interface PreviewState {
  pdf: Uint8Array | null;
  problems: string[];
  isUpdating: boolean;
  error: unknown;
}

const { state, getDocument } = vi.hoisted(() => {
  const initial: PreviewState = { pdf: null, problems: [], isUpdating: false, error: null };
  return { state: initial, getDocument: vi.fn() };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));
vi.mock('../use-live-pdf', async (importOriginal) => {
  const real = await importOriginal<typeof import('../use-live-pdf')>();
  return { ...real, useLivePdf: () => state };
});
vi.mock('../pdfjs-loader', () => ({
  MAX_PREVIEW_PAGES: 10,
  previewDocumentParams: (data: Uint8Array) => ({ data }),
  loadPdfjs: () => Promise.resolve({ getDocument }),
}));

import { LivePdfPreview } from '../LivePdfPreview';
import { PreviewError } from '../use-live-pdf';

function fakeDoc(pages: number): unknown {
  return {
    promise: Promise.resolve({
      numPages: pages,
      getPage: () =>
        Promise.resolve({
          getViewport: () => ({ width: 10, height: 10 }),
          render: () => ({ promise: Promise.resolve() }),
        }),
    }),
    destroy: () => Promise.resolve(),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.pdf = null;
  state.problems = [];
  state.isUpdating = false;
  state.error = null;
});

describe('LivePdfPreview', () => {
  it('draws at most 10 pages and names the rest', async () => {
    state.pdf = new Uint8Array([1]);
    getDocument.mockReturnValue(fakeDoc(12));
    render(<LivePdfPreview request={{ document: {}, language: 'en', sample: 'long' }} />);
    await waitFor(() => {
      expect(screen.getByTestId('live-pdf-pages').querySelectorAll('canvas')).toHaveLength(10);
    });
    expect(screen.getByText('invoiceTemplates.preview.morePages:{"count":2}')).toBeTruthy();
  });

  it('keeps the last PDF with the Updating badge and the error under it', async () => {
    state.pdf = new Uint8Array([1]);
    state.isUpdating = true;
    state.error = new PreviewError(400, { details: { problems: ['document_too_large'] } }, null);
    getDocument.mockReturnValue(fakeDoc(1));
    render(<LivePdfPreview request={{ document: {}, language: 'en' }} />);
    expect(screen.getByText('invoiceTemplates.preview.updating')).toBeTruthy();
    expect(screen.getByText(/invoiceTemplates\.codes\.document_too_large/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('live-pdf-pages').querySelectorAll('canvas')).toHaveLength(1);
    });
  });

  it('says a 429 waits', () => {
    state.error = new PreviewError(429, { code: 'RATE_LIMITED' }, 5);
    render(<LivePdfPreview request={{ document: {}, language: 'en' }} />);
    expect(screen.getByText('invoiceTemplates.preview.rateLimited')).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: /invoiceTemplates.preview.download/,
      }),
    ).toHaveProperty('disabled', true);
  });

  it('reports the width problems of each preview, and none once they clear without a PDF', () => {
    const onProblems = vi.fn();
    getDocument.mockReturnValue(fakeDoc(1));
    const { rerender } = render(
      <LivePdfPreview request={{ document: {}, language: 'en' }} onProblems={onProblems} />,
    );
    state.pdf = new Uint8Array([1]);
    state.problems = ['column_too_narrow:net'];
    rerender(<LivePdfPreview request={{ document: {}, language: 'en' }} onProblems={onProblems} />);
    expect(onProblems).toHaveBeenLastCalledWith(['column_too_narrow:net']);
    // A failed first render of the next draft: no PDF, the problems cleared.
    state.pdf = null;
    state.problems = [];
    state.error = new PreviewError(500, null, null);
    rerender(<LivePdfPreview request={{ document: {}, language: 'en' }} onProblems={onProblems} />);
    expect(onProblems).toHaveBeenLastCalledWith([]);
  });
});
