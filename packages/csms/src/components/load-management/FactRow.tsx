// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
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
    <DescriptionList layout="rows" className="items-baseline">
      <DescriptionItem label={<FormulaLabel label={label} tip={tip} />} labelClassName="w-32">
        {children}
      </DescriptionItem>
    </DescriptionList>
  );
}
