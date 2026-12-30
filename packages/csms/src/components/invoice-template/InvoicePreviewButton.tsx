// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Suspense, lazy, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/content-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';

// Loaded on first open, so settings pages do not pull in the preview and pdf.js.
const DefaultTemplatePreview = lazy(() =>
  import('./DefaultTemplatePreview').then((m) => ({ default: m.DefaultTemplatePreview })),
);

interface Props {
  /** The unsaved settings of the card (key to value), laid over the stored ones. */
  sourcesOverride: Record<string, unknown>;
}

/**
 * Opens the invoice preview of a settings card, also when the card is read-only: it stores
 * nothing. Shown with `settings.invoiceTemplates:read` and access to every site, as the API asks.
 */
export function InvoicePreviewButton({ sourcesOverride }: Props): React.JSX.Element | null {
  const { t } = useTranslation();
  const canRead = useHasPermission('settings.invoiceTemplates:read');
  const allowed = useHasAllSiteAccess() && canRead;
  const [open, setOpen] = useState(false);
  if (!allowed) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Eye className="h-4 w-4" />
        {t('invoiceTemplates.preview.open')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent scrollable className="max-w-[95vw] md:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('invoiceTemplates.preview.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('invoiceTemplates.preview.dialogHelp')}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {open && (
              <Suspense fallback={<LoadingState />}>
                <DefaultTemplatePreview sourcesOverride={sourcesOverride} />
              </Suspense>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
