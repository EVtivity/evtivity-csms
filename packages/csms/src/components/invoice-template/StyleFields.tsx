// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  INVOICE_ADDRESS_PRESETS,
  INVOICE_FONTS,
  INVOICE_SERIF_FONTS,
  INVOICE_LETTERHEAD_MARGIN_MAX_MM,
  INVOICE_LOGO_POSITIONS,
  INVOICE_NUMBER_FORMATS,
  INVOICE_STYLES,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { formatInvoiceAmount } from '@evtivity/lib/invoice-number-format';
import { INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import { accentHidesText } from '@evtivity/lib/invoice-template-rules';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { LetterheadField } from './LetterheadField';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  letterheadSha256: string | null;
  onLetterheadChange: (sha256: string | null) => void;
  /** The invoice language the number format example uses. */
  language: InvoiceLanguage;
  currency: string;
  disabled?: boolean;
}

const EXAMPLE_CENTS = 123_456;

function toLanguage(value: string): InvoiceLanguage {
  return (INVOICE_LANGUAGES as readonly string[]).includes(value)
    ? (value as InvoiceLanguage)
    : 'en';
}

/** A letterhead margin field; the document keeps the last valid whole number. */
function MarginField({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  disabled: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [text, setText] = useState(String(value));
  const parsed = Number(text);
  const valid =
    text.trim() !== '' &&
    Number.isInteger(parsed) &&
    parsed >= 0 &&
    parsed <= INVOICE_LETTERHEAD_MARGIN_MAX_MM;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={text}
        disabled={disabled}
        className={valid ? '' : 'border-destructive'}
        onChange={(e) => {
          setText(e.target.value);
          const next = Number(e.target.value);
          if (
            e.target.value.trim() !== '' &&
            Number.isInteger(next) &&
            next >= 0 &&
            next <= INVOICE_LETTERHEAD_MARGIN_MAX_MM
          ) {
            onChange(next);
          }
        }}
      />
      {!valid && (
        <p className="text-sm text-destructive">{t('invoiceTemplates.letterheadMarginInvalid')}</p>
      )}
    </div>
  );
}

/** The font picker lists the sans-serif families first, then the serif ones. */
const FONT_GROUPS = [
  { key: 'sansSerif', fonts: INVOICE_FONTS.filter((f) => !INVOICE_SERIF_FONTS.includes(f)) },
  { key: 'serif', fonts: INVOICE_FONTS.filter((f) => INVOICE_SERIF_FONTS.includes(f)) },
] as const;

/** Style, colors, font, number format, positions, profiles and the letterhead of a template. */
export function StyleFields({
  document,
  onChange,
  letterheadSha256,
  onLetterheadChange,
  language,
  currency,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const set = <K extends keyof InvoiceTemplateDocument>(
    key: K,
    value: InvoiceTemplateDocument[K],
  ): void => {
    onChange({ ...document, [key]: value });
  };
  const lowContrast = accentHidesText(document);
  const exampleLanguage = toLanguage(language);
  const hasLetterhead = letterheadSha256 != null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="invoice-style">{t('invoiceTemplates.style')}</Label>
          <Select
            id="invoice-style"
            value={document.style}
            disabled={disabled}
            onChange={(e) => {
              set('style', e.target.value as InvoiceTemplateDocument['style']);
            }}
          >
            {INVOICE_STYLES.map((s) => (
              <option key={s} value={s}>
                {t(`invoiceTemplates.styles.${s}`)}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="invoice-accent">{t('invoiceTemplates.accentColor')}</Label>
          <div className="flex items-center gap-2">
            <input
              id="invoice-accent"
              type="color"
              value={document.accentColor}
              disabled={disabled}
              aria-describedby="invoice-accent-help"
              className="h-10 w-16 cursor-pointer rounded-md border bg-background p-1 disabled:cursor-not-allowed"
              onChange={(e) => {
                set('accentColor', e.target.value.toLowerCase());
              }}
            />
            <span className="text-sm">{document.accentColor}</span>
          </div>
          <p id="invoice-accent-help" className="text-xs text-muted-foreground">
            {t('invoiceTemplates.accentColorHelp')}
          </p>
          {lowContrast && (
            <p className="text-sm text-destructive" data-testid="accent-contrast-error">
              {t('invoiceTemplates.codes.accent_low_contrast')}
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="invoice-font">{t('invoiceTemplates.font')}</Label>
          <Select
            id="invoice-font"
            value={document.font}
            disabled={disabled}
            onChange={(e) => {
              set('font', e.target.value as InvoiceTemplateDocument['font']);
            }}
          >
            {FONT_GROUPS.map((group) => (
              <optgroup key={group.key} label={t(`invoiceTemplates.fontGroups.${group.key}`)}>
                {group.fonts.map((f) => (
                  <option key={f} value={f}>
                    {t(`invoiceTemplates.fonts.${f}`)}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground">{t('invoiceTemplates.fontHelp')}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="invoice-number-format">{t('invoiceTemplates.numberFormat')}</Label>
          <Select
            id="invoice-number-format"
            value={document.numberFormat}
            disabled={disabled}
            onChange={(e) => {
              set('numberFormat', e.target.value as InvoiceTemplateDocument['numberFormat']);
            }}
          >
            {INVOICE_NUMBER_FORMATS.map((f) => (
              <option key={f} value={f}>
                {t(`invoiceTemplates.numberFormats.${f}`)}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground" data-testid="number-format-example">
            {t('invoiceTemplates.numberFormatExample', {
              amount: formatInvoiceAmount(
                EXAMPLE_CENTS,
                currency,
                exampleLanguage,
                document.numberFormat,
              ),
            })}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="invoice-logo-position">{t('invoiceTemplates.logoPosition')}</Label>
          <Select
            id="invoice-logo-position"
            value={document.logoPosition}
            disabled={disabled}
            onChange={(e) => {
              set('logoPosition', e.target.value as InvoiceTemplateDocument['logoPosition']);
            }}
          >
            {INVOICE_LOGO_POSITIONS.map((p) => (
              <option key={p} value={p}>
                {t(`invoiceTemplates.logoPositions.${p}`)}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground">{t('invoiceTemplates.logoPositionHelp')}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="invoice-address-preset">{t('invoiceTemplates.addressPreset')}</Label>
          <Select
            id="invoice-address-preset"
            value={document.addressPreset}
            disabled={disabled}
            onChange={(e) => {
              set('addressPreset', e.target.value as InvoiceTemplateDocument['addressPreset']);
            }}
          >
            {INVOICE_ADDRESS_PRESETS.map((p) => (
              <option key={p} value={p}>
                {t(`invoiceTemplates.addressPresets.${p}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {document.addressPreset !== 'standard' && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Checkbox
              id="invoice-fold-marks"
              checked={document.printFoldMarks}
              disabled={disabled}
              aria-describedby="invoice-fold-marks-help"
              onChange={(e) => {
                set('printFoldMarks', e.target.checked);
              }}
            />
            <Label htmlFor="invoice-fold-marks">{t('invoiceTemplates.printFoldMarks')}</Label>
          </div>
          <p id="invoice-fold-marks-help" className="text-xs text-muted-foreground">
            {t('invoiceTemplates.printFoldMarksHelp')}
          </p>
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Checkbox
            id="invoice-small-profile"
            checked={document.smallInvoiceProfile}
            disabled={disabled}
            aria-describedby="invoice-small-profile-help"
            onChange={(e) => {
              set('smallInvoiceProfile', e.target.checked);
            }}
          />
          <Label htmlFor="invoice-small-profile">{t('invoiceTemplates.smallInvoiceProfile')}</Label>
        </div>
        <p id="invoice-small-profile-help" className="text-xs text-muted-foreground">
          {t('invoiceTemplates.smallInvoiceProfileHelp')}
        </p>
      </div>

      <LetterheadField
        letterheadSha256={letterheadSha256}
        disabled={disabled}
        onChange={(sha) => {
          onLetterheadChange(sha);
          if (sha == null && document.letterheadCarriesSellerDetails) {
            set('letterheadCarriesSellerDetails', false);
          }
        }}
      />

      {hasLetterhead && (
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
          <MarginField
            id="invoice-letterhead-top"
            label={t('invoiceTemplates.letterheadTopMm')}
            value={document.letterheadTopMm}
            disabled={disabled}
            onChange={(v) => {
              set('letterheadTopMm', v);
            }}
          />
          <MarginField
            id="invoice-letterhead-bottom"
            label={t('invoiceTemplates.letterheadBottomMm')}
            value={document.letterheadBottomMm}
            disabled={disabled}
            onChange={(v) => {
              set('letterheadBottomMm', v);
            }}
          />
          <p className="text-xs text-muted-foreground sm:col-span-2">
            {t('invoiceTemplates.letterheadMarginHelp')}
          </p>
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Checkbox
            id="invoice-seller-on-letterhead"
            checked={document.letterheadCarriesSellerDetails}
            disabled={disabled || !hasLetterhead}
            aria-describedby="invoice-seller-on-letterhead-help"
            onChange={(e) => {
              set('letterheadCarriesSellerDetails', e.target.checked);
            }}
          />
          <Label htmlFor="invoice-seller-on-letterhead">
            {t('invoiceTemplates.sellerOnLetterhead')}
          </Label>
        </div>
        <p id="invoice-seller-on-letterhead-help" className="text-xs text-muted-foreground">
          {t('invoiceTemplates.sellerOnLetterheadHelp')}
        </p>
      </div>
    </div>
  );
}
