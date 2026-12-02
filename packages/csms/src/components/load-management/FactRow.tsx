// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FormulaLabel, type FormulaTip } from './FormulaLabel';

/** One label beside value fact; `tip` puts the value's calculation behind the label's help icon. */
export function FactRow({
  label,
  tip,
  children,
}: {
  label: string;
  tip?: FormulaTip;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="w-32 shrink-0 text-sm text-muted-foreground">
        <FormulaLabel label={label} tip={tip} />
      </span>
      <span className="text-sm">{children}</span>
    </div>
  );
}
