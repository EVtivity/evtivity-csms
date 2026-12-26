// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The 13 site types as tiles along the canvas edge. Click a tile, or drag it
// onto the site, to draw the site as that type around the same assets.

import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { SiteTypeArt } from './site-type-art';
import { DESIGNER_SITE_TYPES, type DesignerSiteType } from '@evtivity/lib/site-layout-design';

/** The drag data type of a site type tile. */
export const SITE_TYPE_DRAG = 'application/x-evtivity-site-type';

export function SiteTypeTiles({
  current,
  onPick,
  grid = false,
  fit = false,
}: {
  /** Four tiles to a row (in the toolbar's Site menu) instead of one scrolling row. */
  grid?: boolean;
  /** The phone layout's More Tools sheet: as many tiles a row as fit its width. */
  fit?: boolean;
  current: DesignerSiteType;
  onPick: (type: DesignerSiteType) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div
      role="toolbar"
      aria-label={t('layoutDesigner.siteTypeTiles')}
      className={
        fit
          ? 'grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1'
          : grid
            ? 'grid grid-cols-4 gap-1'
            : 'flex max-w-full gap-1 overflow-x-auto rounded-lg border bg-card/95 p-1 shadow-md'
      }
    >
      {DESIGNER_SITE_TYPES.map((type) => {
        const name = t(`layoutDesigner.siteTypes.${type}`);
        const active = type === current;
        return (
          <Button
            key={type}
            type="button"
            variant="ghost"
            size="cell"
            aria-pressed={active}
            aria-label={name}
            title={name}
            draggable
            data-site-type={type}
            className={cn(
              'shrink-0 flex-col gap-1 rounded-md p-1',
              fit ? 'min-w-0' : 'w-24',
              active && 'bg-accent ring-2 ring-primary',
            )}
            onDragStart={(e) => {
              e.dataTransfer.setData(SITE_TYPE_DRAG, type);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => {
              if (!active) onPick(type);
            }}
          >
            <SiteTypeArt type={type} className="h-12 w-20 rounded-sm" />
            <span className="w-full truncate text-center text-xs">{name}</span>
          </Button>
        );
      })}
    </div>
  );
}
