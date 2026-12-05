// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  INVOICE_NUMBER_RESETS,
  invoiceNumberingProblems,
} from '@evtivity/lib/invoice-number-pattern';
import type { InvoiceNumbering } from '@evtivity/lib/invoice-number-pattern';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { describeTemplateCode } from '@/lib/invoice-templates';

/** The tokens a pattern takes, in the order of the insert buttons. */
export const NUMBER_PATTERN_TOKENS = ['{YYYY}', '{YY}', '{MM}', '{DD}', '{SEQ:4}'] as const;

type PatternField = 'invoicePattern' | 'creditNotePattern';
const PATTERN_FIELDS: readonly PatternField[] = ['invoicePattern', 'creditNotePattern'];

export interface NumberingCheck {
  problems: string[];
  overlap: { pattern: string; otherPattern: string; example: string } | null;
  next: { invoice: string; creditNote: string } | null;
}

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  /** The template being edited: its own saved numbering is not an overlap. */
  templateId: string;
  disabled?: boolean;
}

/**
 * The invoice and credit note number patterns with token buttons, the counter
 * reset and start number, the next numbers and an overlap with another series
 * or template, both from the server check.
 */
export function NumberingFields({
  document,
  onChange,
  templateId,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const numbering = document.numbering;
  const inputs = useRef<Partial<Record<PatternField, HTMLInputElement | null>>>({});
  const set = (next: Partial<InvoiceNumbering>): void => {
    onChange({ ...document, numbering: { ...numbering, ...next } });
  };
  const problems = invoiceNumberingProblems(numbering);
  const startInvalid = problems.includes('numbering_start_invalid:startAt');
  const checked = useDebouncedValue(numbering, 500);
  const checkable = problems.length === 0 && invoiceNumberingProblems(checked).length === 0;
  const check = useQuery({
    queryKey: ['invoice-templates', 'numbering-check', templateId, checked],
    queryFn: () =>
      api.post<NumberingCheck>('/v1/invoice-templates/numbering-check', {
        templateId,
        numbering: checked,
      }),
    enabled: checkable,
  });

  function insertToken(field: PatternField, token: string): void {
    const input = inputs.current[field];
    const value = numbering[field];
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    set({ [field]: `${value.slice(0, start)}${token}${value.slice(end)}` });
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const fieldProblems = (field: PatternField): string[] =>
    problems.filter((code) => code.endsWith(`:${field}`));
  const overlapBetween = problems.includes('numbering_patterns_overlap');

  return (
    <div className="space-y-6" data-testid="numbering-fields">
      {PATTERN_FIELDS.map((field) => {
        const own = fieldProblems(field);
        const helpId = `invoice-${field}-help`;
        const errorId = `invoice-${field}-error`;
        return (
          <div key={field} className="grid gap-2">
            <Label htmlFor={`invoice-${field}`}>{t(`invoiceTemplates.numbering.${field}`)}</Label>
            <Input
              id={`invoice-${field}`}
              ref={(el) => {
                inputs.current[field] = el;
              }}
              value={numbering[field]}
              disabled={disabled}
              aria-invalid={own.length > 0}
              aria-describedby={own.length > 0 ? `${errorId} ${helpId}` : helpId}
              className={own.length > 0 ? 'border-destructive' : ''}
              onChange={(e) => {
                set({ [field]: e.target.value });
              }}
            />
            <div className="flex flex-wrap gap-2">
              {NUMBER_PATTERN_TOKENS.map((token) => (
                <Button
                  key={token}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  aria-label={t('invoiceTemplates.numbering.insertToken', {
                    token,
                    field: t(`invoiceTemplates.numbering.${field}`),
                  })}
                  onClick={() => {
                    insertToken(field, token);
                  }}
                >
                  {token}
                </Button>
              ))}
            </div>
            <p id={helpId} className="text-xs text-muted-foreground">
              {t('invoiceTemplates.numbering.patternHelp')}
            </p>
            {own.length > 0 && (
              <p id={errorId} className="text-sm text-destructive">
                {own.map((code) => describeTemplateCode(code, t)).join(' ')}
              </p>
            )}
          </div>
        );
      })}
      {overlapBetween && (
        <p className="text-sm text-destructive">
          {describeTemplateCode('numbering_patterns_overlap', t)}
        </p>
      )}
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="invoice-number-reset">{t('invoiceTemplates.numbering.reset')}</Label>
          <Select
            id="invoice-number-reset"
            value={numbering.reset}
            disabled={disabled}
            aria-describedby="invoice-number-reset-help"
            onChange={(e) => {
              set({ reset: e.target.value as InvoiceNumbering['reset'] });
            }}
          >
            {INVOICE_NUMBER_RESETS.map((reset) => (
              <option key={reset} value={reset}>
                {t(`invoiceTemplates.numbering.resets.${reset}`)}
              </option>
            ))}
          </Select>
          <p id="invoice-number-reset-help" className="text-xs text-muted-foreground">
            {t('invoiceTemplates.numbering.resetHelp')}
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="invoice-number-start">{t('invoiceTemplates.numbering.startAt')}</Label>
          <Input
            id="invoice-number-start"
            type="number"
            value={Number.isNaN(numbering.startAt) ? '' : String(numbering.startAt)}
            disabled={disabled}
            aria-invalid={startInvalid}
            aria-describedby="invoice-number-start-help"
            className={startInvalid ? 'border-destructive' : ''}
            onChange={(e) => {
              set({ startAt: e.target.value === '' ? Number.NaN : Number(e.target.value) });
            }}
          />
          <p id="invoice-number-start-help" className="text-xs text-muted-foreground">
            {t('invoiceTemplates.numbering.startAtHelp')}
          </p>
          {startInvalid && (
            <p className="text-sm text-destructive">
              {describeTemplateCode('numbering_start_invalid:startAt', t)}
            </p>
          )}
        </div>
      </div>
      {checkable && check.data?.overlap != null && (
        <p className="text-sm text-destructive" role="alert" data-testid="numbering-overlap">
          {t('invoiceTemplates.numbering.overlap', { ...check.data.overlap })}
        </p>
      )}
      {checkable && check.data?.next != null && (
        <dl className="grid gap-1 text-sm" data-testid="numbering-next">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">{t('invoiceTemplates.numbering.nextInvoice')}</dt>
            <dd className="font-medium wrap-anywhere">{check.data.next.invoice}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">
              {t('invoiceTemplates.numbering.nextCreditNote')}
            </dt>
            <dd className="font-medium wrap-anywhere">{check.data.next.creditNote}</dd>
          </div>
        </dl>
      )}
      {checkable && check.isError && (
        <p className="text-sm text-destructive">
          {getErrorMessage(check.error, t, 'invoiceTemplates.numbering.checkFailed')}
        </p>
      )}
    </div>
  );
}
