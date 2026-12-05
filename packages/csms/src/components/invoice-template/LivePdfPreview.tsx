// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/content-state';
import { getErrorMessage } from '@/lib/error-message';
import { describeTemplateCode, templateProblems } from '@/lib/invoice-templates';
import { PreviewError, useLivePdf } from './use-live-pdf';
import type { LivePdfRequest } from './use-live-pdf';
import { MAX_PREVIEW_PAGES, loadPdfjs, previewDocumentParams } from './pdfjs-loader';

interface Props {
  /** What to render; null renders nothing. */
  request: LivePdfRequest | null;
  /** Called with the column width problems of each PDF that renders. */
  onProblems?: (problems: string[]) => void;
}

/** Draws the pages of a PDF to canvases (at most 10). */
function PdfPages({ pdf }: { pdf: Uint8Array }): React.JSX.Element {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const [pageCount, setPageCount] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Read through a function: the effect cleanup sets the flag between awaits.
    const isCancelled = (): boolean => cancelled;
    const host = container.current;
    if (host == null) return;
    void (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const task = pdfjs.getDocument(previewDocumentParams(pdf));
        const doc = await task.promise;
        if (isCancelled()) return;
        setPageCount(doc.numPages);
        const canvases: HTMLCanvasElement[] = [];
        for (let n = 1; n <= Math.min(doc.numPages, MAX_PREVIEW_PAGES); n++) {
          const page = await doc.getPage(n);
          const viewport = page.getViewport({ scale: 1.5 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.className = 'w-full h-auto border rounded-sm bg-card shadow-xs';
          canvas.setAttribute('aria-label', t('invoiceTemplates.preview.pageLabel', { page: n }));
          canvas.setAttribute('role', 'img');
          await page.render({ canvas, viewport }).promise;
          canvases.push(canvas);
        }
        if (isCancelled()) return;
        host.replaceChildren(...canvases);
        setFailed(false);
        void task.destroy();
      } catch (err) {
        console.warn('Invoice preview could not be drawn', err);
        if (!isCancelled()) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, t]);

  return (
    <div className="space-y-3">
      <div ref={container} className="space-y-3" data-testid="live-pdf-pages" />
      {failed && (
        <p className="text-sm text-destructive">{t('invoiceTemplates.preview.drawFailed')}</p>
      )}
      {pageCount > MAX_PREVIEW_PAGES && (
        <p className="text-sm text-muted-foreground">
          {t('invoiceTemplates.preview.morePages', { count: pageCount - MAX_PREVIEW_PAGES })}
        </p>
      )}
    </div>
  );
}

/**
 * The live PDF preview: the exact server PDF of the draft, re-rendered 800 ms
 * after the last change. The last good PDF stays while the next one renders
 * or fails. Read-only.
 */
export function LivePdfPreview({ request, onProblems }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { pdf, problems: widthProblems, isUpdating, error } = useLivePdf(request);
  const problems = error instanceof PreviewError ? templateProblems(error.body) : null;
  const onProblemsRef = useRef(onProblems);
  onProblemsRef.current = onProblems;

  useEffect(() => {
    onProblemsRef.current?.(widthProblems);
  }, [widthProblems]);

  function download(): void {
    if (pdf == null) return;
    const url = URL.createObjectURL(new Blob([pdf.slice()], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'invoice-test.pdf';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3" data-testid="live-pdf-preview">
      <div className="flex flex-wrap items-center gap-2">
        {isUpdating && <Badge variant="info">{t('invoiceTemplates.preview.updating')}</Badge>}
        <div className="flex-1" />
        <Button type="button" variant="outline" disabled={pdf == null} onClick={download}>
          <Download className="h-4 w-4" />
          {t('invoiceTemplates.preview.download')}
        </Button>
      </div>
      {error != null && (
        <div className="text-sm text-destructive" role="alert">
          {problems != null ? (
            <ul className="list-disc pl-4">
              {problems.map((p) => (
                <li key={p}>{describeTemplateCode(p, t)}</li>
              ))}
            </ul>
          ) : error instanceof PreviewError && error.status === 429 ? (
            t('invoiceTemplates.preview.rateLimited')
          ) : (
            getErrorMessage(error, t, 'invoiceTemplates.preview.failed')
          )}
        </div>
      )}
      {pdf != null ? <PdfPages pdf={pdf} /> : isUpdating ? <LoadingState /> : null}
    </div>
  );
}
