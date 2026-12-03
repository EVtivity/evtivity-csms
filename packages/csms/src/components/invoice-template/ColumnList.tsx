// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import {
  LOCKED_SESSION_TABLE_COLUMNS,
  MAX_SESSION_TABLE_COLUMNS,
  SESSION_TABLE_COLUMNS,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceTemplateDocument,
  SessionTableColumn,
} from '@evtivity/lib/invoice-template-document';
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

/**
 * The line table columns: the printed ones first in print order (move up or
 * down), then the others. Locked columns cannot be unchecked; at most 10 print.
 */
export function ColumnList({ document, onChange, disabled = false }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const chosen = document.columns;
  const others = SESSION_TABLE_COLUMNS.filter((c) => !chosen.includes(c));
  const full = chosen.length >= MAX_SESSION_TABLE_COLUMNS;
  const setColumns = (columns: SessionTableColumn[]): void => {
    onChange({ ...document, columns });
  };

  const row = (column: SessionTableColumn, index: number | null): React.JSX.Element => {
    const locked = LOCKED_SESSION_TABLE_COLUMNS.includes(column);
    const checked = index != null;
    const name = t(`invoiceTemplates.columns.${column}`);
    const id = `invoice-column-${column}`;
    return (
      <li key={column} className="flex flex-wrap items-center gap-3 p-3" data-testid={id}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Checkbox
            id={id}
            checked={checked}
            disabled={disabled || locked || (!checked && full)}
            aria-label={t('invoiceTemplates.showColumn', { name })}
            onChange={(e) => {
              if (e.target.checked) setColumns([...chosen, column]);
              else setColumns(chosen.filter((c) => c !== column));
            }}
          />
          <Label htmlFor={id} className="truncate">
            {name}
          </Label>
          {locked && (
            <Lock
              className="h-3 w-3 text-muted-foreground"
              aria-label={t('invoiceTemplates.lockedColumn')}
            />
          )}
        </div>
        {index != null && (
          <div className="flex items-center gap-1">
            <MoveUpIconButton
              title={t('invoiceTemplates.moveUp')}
              disabled={disabled || index === 0}
              onClick={() => {
                setColumns(moveItem(chosen, index, -1));
              }}
            />
            <MoveDownIconButton
              title={t('invoiceTemplates.moveDown')}
              disabled={disabled || index === chosen.length - 1}
              onClick={() => {
                setColumns(moveItem(chosen, index, 1));
              }}
            />
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border" data-testid="column-list">
        {chosen.map((column, index) => row(column, index))}
        {others.map((column) => row(column, null))}
      </ul>
      {full && <p className="text-xs text-muted-foreground">{t('invoiceTemplates.columnsMax')}</p>}
    </div>
  );
}
