// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Label } from '@/components/ui/label';
import { HelpTip } from '@/components/ui/help-tip';

/** A text label with its help in a hover tooltip, for a control with no htmlFor. */
export function HintedLabel({ label, hint }: { label: string; hint: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1.5 text-sm font-medium">
      <HelpTip content={hint} label={t('loadManagement.helpFor', { label })}>
        <span>{label}</span>
      </HelpTip>
    </div>
  );
}

/** The label of a form field with its help text in a hover tooltip. */
export function FieldLabel({
  htmlFor,
  label,
  hint,
}: {
  htmlFor: string;
  label: string;
  hint?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {hint != null && <HelpTip content={hint} label={t('loadManagement.helpFor', { label })} />}
    </div>
  );
}
