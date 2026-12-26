// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Picks the page of a dropped PDF that holds the floor plan: a small picture
// of each page, click one to lay it on the floor.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CloseIconButton } from '@/components/close-icon-button';
import { SectionHeading } from '@/components/ui/section-heading';
import type { PlanPdf } from './plan-file';

/** Pages shown to pick from; a plan set with more pages is rare. */
export const MAX_PICKER_PAGES = 40;

export function PdfPagePicker({
  pdf,
  onPick,
  onCancel,
}: {
  pdf: PlanPdf;
  onPick: (page: number) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [thumbs, setThumbs] = useState<(string | null)[]>([]);
  const count = Math.min(pdf.pageCount, MAX_PICKER_PAGES);
  useEffect(() => {
    const run = { stopped: false };
    const stopped = (): boolean => run.stopped;
    void (async () => {
      for (let n = 1; n <= count && !stopped(); n++) {
        let picture: string | null = null;
        try {
          picture = await pdf.thumbnail(n);
        } catch (err) {
          console.warn('A PDF page picture could not be drawn, showing its number', err);
        }
        if (stopped()) return;
        setThumbs((list) => {
          const next = [...list];
          next[n - 1] = picture;
          return next;
        });
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [pdf, count]);

  return (
    <div
      data-designer-ui
      role="dialog"
      aria-label={t('layoutDesigner.plan.pickPage')}
      className="absolute inset-x-3 top-1/2 z-10 mx-auto max-h-[70%] max-w-2xl -translate-y-1/2 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <SectionHeading as="h2" title={t('layoutDesigner.plan.pickPage')} />
        <CloseIconButton title={t('common.close')} onClick={onCancel} />
      </div>
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
        {Array.from({ length: count }, (_, i) => {
          const picture = thumbs[i];
          const label = t('layoutDesigner.plan.page', { n: i + 1 });
          return (
            <button
              key={i}
              type="button"
              aria-label={label}
              className="flex flex-col items-center gap-1 rounded-md border bg-background p-1 text-xs text-muted-foreground transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              onClick={() => {
                onPick(i + 1);
              }}
            >
              {picture != null ? (
                <img src={picture} alt="" className="h-24 w-full object-contain" />
              ) : (
                <span className="flex h-24 w-full items-center justify-center">{i + 1}</span>
              )}
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      {pdf.pageCount > count && (
        <p className="mt-3 text-xs text-muted-foreground">
          {t('layoutDesigner.plan.morePages', { count: pdf.pageCount - count })}
        </p>
      )}
    </div>
  );
}
