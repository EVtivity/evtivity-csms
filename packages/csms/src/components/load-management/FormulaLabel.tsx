// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { HelpTip } from '@/components/ui/help-tip';
import type { FormulaText } from './formula-text';

export type FormulaTip = FormulaText | readonly FormulaText[] | null | undefined;

function tipList(tip: FormulaTip): readonly FormulaText[] {
  if (tip == null) return [];
  return 'formula' in tip ? [tip] : tip;
}

/**
 * The label of a calculated value with its calculation behind the shared help
 * icon: the formula in plain words, then the same formula with the real
 * numbers (several when one label covers several values). The tooltip opens
 * while the label or the icon is hovered or the icon has focus; the value
 * itself stays plain text. Without a tip it is the label alone.
 */
export function FormulaLabel({
  label,
  tip,
  name,
  className,
}: {
  label: React.ReactNode;
  tip: FormulaTip;
  /** The label in words, for the icon's accessible name when `label` is not a string. */
  name?: string;
  className?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const tips = tipList(tip);
  if (tips.length === 0) return <span className={className}>{label}</span>;
  return (
    <HelpTip
      className={className}
      label={t('loadManagement.formulaHelp', {
        label: name ?? (typeof label === 'string' ? label : ''),
      })}
      content={formulaContent(tips)}
    >
      {label}
    </HelpTip>
  );
}

/**
 * The help icon alone, for a label that is itself a control (a row toggle):
 * it sits right after that label.
 */
export function FormulaHint({
  name,
  tip,
}: {
  name: string;
  tip: FormulaTip;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const tips = tipList(tip);
  if (tips.length === 0) return null;
  return (
    <HelpTip
      label={t('loadManagement.formulaHelp', { label: name })}
      content={formulaContent(tips)}
    />
  );
}

function formulaContent(tips: readonly FormulaText[]): React.JSX.Element {
  return (
    <span className="block space-y-2" data-testid="formula-tooltip">
      {tips.map((f) => (
        <span key={f.formula} className="block space-y-0.5">
          <span className="block">{f.formula}</span>
          <span className="block tabular-nums">{f.calculation}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * A labelled figure: the label with its calculation (`FormulaLabel`), then
 * the value as plain text.
 */
export function FormulaFigure({
  label,
  tip,
  children,
  className,
}: {
  label: React.ReactNode;
  tip: FormulaTip;
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <span className={className ?? 'inline-flex flex-wrap items-center gap-x-1'}>
      <FormulaLabel label={label} tip={tip} />
      <span className="tabular-nums">{children}</span>
    </span>
  );
}
