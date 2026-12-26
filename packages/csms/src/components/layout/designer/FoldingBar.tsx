// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A bar at the bottom of the designer that folds to a small button with its
// name, so the drawing gets the room. The browser remembers each bar.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';

const storageKey = (id: string): string => `layout-designer-bar:${id}`;

/** Whether the bar is open: as the user left it, else `initial`. */
export function useFoldingBar(id: string, initial: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(storageKey(id));
      return stored == null ? initial : stored === 'open';
    } catch {
      // fail-open: storage is unavailable in private mode, so the default shows
      return initial;
    }
  });
  return [
    open,
    (next) => {
      setOpen(next);
      try {
        localStorage.setItem(storageKey(id), next ? 'open' : 'folded');
      } catch {
        // fail-open: storage is unavailable in private mode, so the choice lasts for this page only
      }
    },
  ];
}

/** The small button of a folded bar. */
export function FoldedBar({
  name,
  onOpen,
}: {
  name: string;
  onOpen: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="outline"
      size="touch"
      data-designer-ui
      aria-expanded={false}
      aria-label={t('layoutDesigner.bars.unfold', { name })}
      className="pointer-events-auto gap-1 bg-card/95 shadow-md"
      onClick={onOpen}
    >
      {name}
      <ChevronUp className="h-4 w-4" aria-hidden="true" />
    </Button>
  );
}

/** An open bar with its fold button at the end. */
export function OpenBar({
  name,
  onFold,
  children,
}: {
  name: string;
  onFold: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const label = t('layoutDesigner.bars.fold', { name });
  return (
    <div className="pointer-events-none flex max-w-full items-center gap-1">
      {children}
      <Tooltip content={label} side="top">
        <Button
          type="button"
          variant="outline"
          size="icon-touch"
          data-designer-ui
          aria-expanded
          aria-label={label}
          className="pointer-events-auto bg-card/95 shadow-md"
          onClick={onFold}
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Button>
      </Tooltip>
    </div>
  );
}
