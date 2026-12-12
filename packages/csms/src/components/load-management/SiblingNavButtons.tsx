// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { type InfrastructureSelection } from './load-management-types';
import { PrevNextButtons } from '@/components/ui/prev-next-buttons';

/**
 * Previous and next arrows in a detail pane header: they select the item's
 * siblings (same kind, same parent, the tree's order) through the tree's own
 * `onSelect`, so the tree selection moves with them. The outline buttons and
 * chevrons of `EntityNavButtons`, at the 40 px icon size of the header actions
 * beside them, right after the item's name. Always shown (owner decision
 * 2026-12-01): previous is off on the first item and next on the last, both
 * when the item has no sibling.
 */
export function SiblingNavButtons({
  siblings,
  current,
  onSelect,
}: {
  siblings: readonly InfrastructureSelection[];
  current: InfrastructureSelection;
  onSelect: (selection: InfrastructureSelection) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const index = siblings.findIndex((s) => s.kind === current.kind && s.id === current.id);
  const prev = index > 0 ? siblings[index - 1] : undefined;
  const next = index >= 0 ? siblings[index + 1] : undefined;
  const prevLabel = t('loadManagement.previousItem');
  const nextLabel = t('loadManagement.nextItem');
  return (
    <PrevNextButtons
      data-testid="sibling-nav"
      prevLabel={prevLabel}
      nextLabel={nextLabel}
      prevDisabled={prev == null}
      nextDisabled={next == null}
      onPrev={() => {
        if (prev != null) onSelect(prev);
      }}
      onNext={() => {
        if (next != null) onSelect(next);
      }}
    />
  );
}
