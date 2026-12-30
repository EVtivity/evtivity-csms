// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import {
  INVOICE_CUSTOM_COLUMNS,
  MAX_SESSION_TABLE_COLUMNS,
  MIN_SESSION_TABLE_COLUMNS,
  SESSION_TABLE_COLUMNS,
  defaultInvoiceColumn,
  isCustomColumnKey,
  isCustomInvoiceColumn,
  newCustomInvoiceColumn,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceTableColumn,
  InvoiceTableColumnKey,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible } from '@/components/ui/collapsible';
import { Label } from '@/components/ui/label';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { customColumnName, templateTextError } from '@/lib/invoice-templates';
import { ColumnCaptionFields, captionSubject } from './ColumnCaptionFields';
import { ColumnFormatFields } from './ColumnFormatFields';
import { CustomColumnFields } from './CustomColumnFields';
import { moveItem } from './move-item';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  /** The invoice language the editor edits: the captions show in it. */
  language: InvoiceLanguage;
  /** The editor's save problems: the cell text and the caption show their own. */
  problems?: readonly string[];
  disabled?: boolean;
}

function newColumn(key: InvoiceTableColumnKey): InvoiceTableColumn {
  return isCustomColumnKey(key) ? newCustomInvoiceColumn(key) : defaultInvoiceColumn(key);
}

/**
 * The line table columns: the printed ones first in print order (move up or
 * down, width, alignment, format and captions under Format), then the others:
 * the standard columns and one more custom column while fewer than five
 * print. Locked columns cannot be unchecked; 2 to 10 print.
 */
export function ColumnList({
  document,
  onChange,
  language,
  problems = [],
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const chosen = document.columns;
  const chosenKeys = chosen.map((c) => c.key);
  const nextCustom = INVOICE_CUSTOM_COLUMNS.find((k) => !chosenKeys.includes(k));
  const others: InvoiceTableColumnKey[] = [
    ...SESSION_TABLE_COLUMNS.filter((k) => !chosenKeys.includes(k)),
    ...(nextCustom != null ? [nextCustom] : []),
  ];
  const full = chosen.length >= MAX_SESSION_TABLE_COLUMNS;
  // A column with an error at one of its fields is open, so its error always shows.
  const [openColumns, setOpenColumns] = useState<ReadonlySet<InvoiceTableColumnKey>>(new Set());
  const failing = chosen.filter(
    (c) =>
      !openColumns.has(c.key) &&
      [`${c.key}.text`, captionSubject(c, language)].some(
        (subject) => templateTextError(problems, subject, t) != null,
      ),
  );
  if (failing.length > 0) {
    setOpenColumns(new Set([...openColumns, ...failing.map((c) => c.key)]));
  }
  const setColumns = (columns: InvoiceTableColumn[]): void => {
    onChange({ ...document, columns });
  };
  const replace = (column: InvoiceTableColumn): void => {
    setColumns(chosen.map((c) => (c.key === column.key ? column : c)));
  };

  const summary = (column: InvoiceTableColumn): string =>
    t('invoiceTemplates.columnFormat.summary', {
      width:
        column.width === 'auto'
          ? t('invoiceTemplates.columnFormat.widthAuto')
          : String(column.width),
      align: t(`invoiceTemplates.columnFormat.aligns.${column.align}`),
    });

  const row = (key: InvoiceTableColumnKey, index: number | null): React.JSX.Element => {
    const column = index != null ? chosen[index] : undefined;
    const checked = column != null;
    const name = isCustomColumnKey(key)
      ? customColumnName(key, t)
      : t(`invoiceTemplates.columns.${key}`);
    const id = `invoice-column-${key}`;
    return (
      <li key={key} className="space-y-2 p-3" data-testid={id}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Checkbox
              id={id}
              checked={checked}
              disabled={
                disabled ||
                (!checked && full) ||
                (checked && chosen.length <= MIN_SESSION_TABLE_COLUMNS)
              }
              aria-label={t('invoiceTemplates.showColumn', { name })}
              onChange={(e) => {
                if (e.target.checked) setColumns([...chosen, newColumn(key)]);
                else setColumns(chosen.filter((c) => c.key !== key));
              }}
            />
            <Label htmlFor={id} className="truncate">
              {name}
            </Label>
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
        </div>
        {column != null && (
          <Collapsible
            title={t('invoiceTemplates.columnFormat.title', { name })}
            summary={summary(column)}
            open={openColumns.has(key)}
            onOpenChange={(open) => {
              setOpenColumns((prev) => {
                const next = new Set(prev);
                if (open) next.add(key);
                else next.delete(key);
                return next;
              });
            }}
            data-testid={`${id}-details`}
          >
            {isCustomInvoiceColumn(column) && (
              <CustomColumnFields
                column={column}
                onChange={replace}
                problems={problems}
                disabled={disabled}
              />
            )}
            <ColumnFormatFields column={column} onChange={replace} disabled={disabled} />
            <ColumnCaptionFields
              document={document}
              column={column}
              onChange={onChange}
              language={language}
              problems={problems}
              disabled={disabled}
            />
          </Collapsible>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border" data-testid="column-list">
        {chosen.map((column, index) => row(column.key, index))}
        {others.map((key) => row(key, null))}
      </ul>
      {full && <p className="text-xs text-muted-foreground">{t('invoiceTemplates.columnsMax')}</p>}
    </div>
  );
}
