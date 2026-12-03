// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { LOCKED_INVOICE_BLOCKS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { moveItem } from './move-item';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled?: boolean;
}

/** The body blocks in print order: show or hide each, move it up or down. Locked blocks always show. */
export function BlockList({ document, onChange, disabled = false }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const blocks = document.blocks;
  return (
    <ul className="divide-y rounded-md border" data-testid="block-list">
      {blocks.map((block, index) => {
        const locked = LOCKED_INVOICE_BLOCKS.includes(block.type);
        const name = t(`invoiceTemplates.blocks.${block.type}`);
        const id = `invoice-block-${block.type}`;
        return (
          <li key={block.type} className="flex flex-wrap items-center gap-3 p-3" data-testid={id}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Checkbox
                id={id}
                checked={locked || block.visible}
                disabled={disabled || locked}
                aria-label={t('invoiceTemplates.showBlock', { name })}
                onChange={(e) => {
                  const visible = e.target.checked;
                  onChange({
                    ...document,
                    blocks: blocks.map((b, i) => (i === index ? { ...b, visible } : b)),
                  });
                }}
              />
              <Label htmlFor={id} className="truncate">
                {name}
              </Label>
              {locked && (
                <span
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                  title={t('invoiceTemplates.lockedBlock')}
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">
                    {t('invoiceTemplates.lockedBlock')}
                  </span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <MoveUpIconButton
                title={t('invoiceTemplates.moveUp')}
                disabled={disabled || index === 0}
                onClick={() => {
                  onChange({ ...document, blocks: moveItem(blocks, index, -1) });
                }}
              />
              <MoveDownIconButton
                title={t('invoiceTemplates.moveDown')}
                disabled={disabled || index === blocks.length - 1}
                onClick={() => {
                  onChange({ ...document, blocks: moveItem(blocks, index, 1) });
                }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
