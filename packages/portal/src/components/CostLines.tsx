// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { DescriptionItem } from '@/components/ui/description-list';
import { formatCents } from '@/lib/utils';

/** A billed part of a session with its tax, from the API. */
export interface SessionCostLine {
  part: 'energy' | 'time' | 'session' | 'idle' | 'reservation';
  grossCents: number;
}

/**
 * What the cost is made of, inside a description list. A cost of one energy part needs no
 * list; every fee is named.
 */
export function CostLines({
  lines,
  currency,
}: {
  lines: SessionCostLine[] | null | undefined;
  currency: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (lines == null || (lines.length === 1 && lines[0]?.part === 'energy')) return null;
  return (
    <>
      {lines.map((line) => (
        <DescriptionItem key={line.part} label={t(`costPart.${line.part}`)}>
          {formatCents(line.grossCents, currency)}
        </DescriptionItem>
      ))}
    </>
  );
}
