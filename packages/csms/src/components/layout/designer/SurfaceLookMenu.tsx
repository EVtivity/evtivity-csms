// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The look of the selected walls, floors and structures: a material (concrete, brick, stone and
// so on) and a color.
// Each pick is one undo step.

import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Paintbrush } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResetButton } from '@/components/reset-button';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { SURFACE_MATERIALS, type Appearance } from '@evtivity/lib/site-layout-design';
import type { Rect } from './label-places';
import { menuPlace } from './stage-place';
import { freeBoxRound } from './use-free-area';
import { useMenuDismiss } from './use-menu-dismiss';
import { MATERIAL_LOOK, SURFACE_SWATCHES as SWATCHES } from './surface-materials';

/** The menu's own border, which its scroll height leaves out. */
const BORDERS_PX = 2;

export function SurfaceLookMenu({
  item,
  value,
  onChange,
}: {
  /** What the selection draws, in px of the stage: the menu opens beside it, so its look shows. */
  item: Rect;
  /** The look of the first selected surface (absent: the kind's own look). */
  value: Appearance | undefined;
  /** Undefined goes back to the kind's own look. */
  onChange: (look: Appearance | undefined) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number }>({
    left: 0,
    top: 0,
  });
  useMenuDismiss(open, buttonRef, () => {
    setOpen(false);
  });
  // Every render while open: the bar follows the selection on the screen.
  useLayoutEffect(() => {
    const [button, menu] = [buttonRef.current, menuRef.current];
    const bar = button?.closest('[role="toolbar"]')?.getBoundingClientRect();
    const stage = button?.closest('[data-designer-stage]')?.getBoundingClientRect();
    const free = button == null ? null : freeBoxRound(button);
    if (button == null || menu == null || bar == null || stage == null || free == null) return;
    const anchor = button.getBoundingClientRect();
    const at = menuPlace({
      anchor,
      avoid: {
        left: Math.min(bar.left, stage.left + item.left),
        top: Math.min(bar.top, stage.top + item.top),
        right: Math.max(bar.right, stage.left + item.right),
        bottom: Math.max(bar.bottom, stage.top + item.bottom),
      },
      free,
      size: { width: menu.offsetWidth, height: menu.scrollHeight + BORDERS_PX },
    });
    const next = { left: at.left - anchor.left, top: at.top - anchor.top, maxHeight: at.maxHeight };
    setPlace((was) =>
      was.left === next.left && was.top === next.top && was.maxHeight === next.maxHeight
        ? was
        : next,
    );
  });
  const label = t('layoutDesigner.look.label');
  const material = value?.material;
  const color = value?.color ?? MATERIAL_LOOK[material ?? 'concrete'].color;
  return (
    <div ref={buttonRef} className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-pressed={open}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        <Paintbrush className="h-4 w-4" />
      </Button>
      {open && (
        <div
          ref={menuRef}
          role="group"
          aria-label={label}
          data-designer-menu
          className="absolute z-20 w-64 space-y-3 overflow-y-auto rounded-lg border bg-card p-3 shadow-lg"
          style={place}
        >
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              {t('layoutDesigner.look.material')}
            </p>
            <div className="grid grid-cols-2 gap-1">
              {SURFACE_MATERIALS.map((m) => (
                <Button
                  key={m}
                  type="button"
                  variant={material === m ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={material === m}
                  className="justify-start"
                  onClick={() => {
                    // A new material takes its own color unless one was picked.
                    onChange({
                      material: m,
                      ...(value?.color != null ? { color: value.color } : {}),
                    });
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 shrink-0 rounded-sm border"
                    style={{ background: MATERIAL_LOOK[m].color }}
                  />
                  {t(`layoutDesigner.look.materials.${m}`)}
                </Button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              {t('layoutDesigner.look.color')}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {SWATCHES.map((c) => (
                <Tooltip key={c} content={c}>
                  <button
                    type="button"
                    aria-label={c}
                    aria-pressed={value?.color === c}
                    className={cn(
                      'h-6 w-6 rounded-full border focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
                      value?.color === c && 'ring-2 ring-primary',
                    )}
                    style={{ background: c }}
                    onClick={() => {
                      onChange({ ...value, color: c });
                    }}
                  />
                </Tooltip>
              ))}
              <input
                type="color"
                aria-label={t('layoutDesigner.look.customColor')}
                title={t('layoutDesigner.look.customColor')}
                value={color}
                className="h-6 w-8 cursor-pointer rounded-sm border bg-transparent"
                onChange={(e) => {
                  onChange({ ...value, color: e.target.value.toLowerCase() });
                }}
              />
            </div>
          </div>
          <ResetButton
            access="local"
            label={t('layoutDesigner.look.reset')}
            disabled={value == null}
            onClick={() => {
              onChange(undefined);
            }}
          />
        </div>
      )}
    </div>
  );
}
