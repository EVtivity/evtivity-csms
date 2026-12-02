// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FormulaLabel, type FormulaTip } from './FormulaLabel';

/** One label over value pair of the two-column fact grid; `tip` puts the value's calculation behind the label's help icon. */
export function FactPair({
  label,
  tip,
  children,
}: {
  label: string;
  tip?: FormulaTip;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">
        <FormulaLabel label={label} tip={tip} />
      </p>
      <div className="text-sm">{children}</div>
    </div>
  );
}
