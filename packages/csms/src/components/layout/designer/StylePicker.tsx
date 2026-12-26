// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The style picker of a station or Local Controller: a tile per style that fits it, each a
// picture rendered from
// the real 3D model, the automatic model first; a click applies the style.
// The phone layout shows it as a docked bottom sheet, non-modal, so the
// canvas above it shows the pick.

import { useTranslation } from 'react-i18next';
import { Box } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CloseIconButton } from '@/components/close-icon-button';
import { cn } from '@/lib/utils';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useStationThumbnail } from '../use-station-thumbnail';
import type { ThumbnailModel } from '../site-layout-station-thumbnail';

export interface StyleOption {
  /** The style key, or `auto` for the automatic model. */
  key: string;
  label: string;
  /** The picture's model (rendered once per model, color and theme). */
  model: ThumbnailModel;
}

function StyleTile({
  option,
  plateColor,
  selected,
  onPick,
}: {
  option: StyleOption;
  plateColor: string;
  selected: boolean;
  onPick: () => void;
}): React.JSX.Element {
  const picture = useStationThumbnail(option.model, plateColor);
  return (
    <Button
      type="button"
      variant="ghost"
      size="cell"
      title={option.label}
      aria-label={option.label}
      aria-pressed={selected}
      data-style-tile={option.key}
      className={cn(
        'flex-col gap-1 rounded-md p-1.5 hover:bg-accent',
        selected && 'bg-primary/10 ring-2 ring-ring',
      )}
      onClick={onPick}
    >
      {picture != null ? (
        <img src={picture} alt="" className="h-[72px] w-[54px] object-contain" />
      ) : (
        <Box className="h-6 w-6 text-muted-foreground" />
      )}
      <span className="line-clamp-2 w-full text-center text-xs leading-tight">{option.label}</span>
    </Button>
  );
}

export function StylePicker({
  title,
  name,
  hint,
  options,
  current,
  plateColor,
  onPick,
  onClose,
  sheet = false,
}: {
  /** The phone layout: a non-modal bottom sheet, four tiles a row. */
  sheet?: boolean;
  title: string;
  /** The station or controller the styles are for. */
  name: string;
  hint: string;
  options: readonly StyleOption[];
  current: string;
  plateColor: string;
  onPick: (key: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const tiles = options.map((o) => (
    <StyleTile
      key={o.key}
      option={o}
      plateColor={plateColor}
      selected={o.key === current}
      onPick={() => {
        onPick(o.key);
      }}
    />
  ));
  if (sheet) {
    return (
      <div data-designer-ui className="contents">
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          variant="sheet"
          modal={false}
        >
          <DialogContent className="max-h-[55dvh]">
            <DialogHeader>
              <DialogTitle className="text-base">{title}</DialogTitle>
              <DialogDescription className="truncate">{name}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <p className="pb-1 text-xs text-muted-foreground">{hint}</p>
              <div className="grid grid-cols-4 gap-1">{tiles}</div>
            </DialogBody>
          </DialogContent>
        </Dialog>
      </div>
    );
  }
  return (
    <section
      data-designer-ui
      aria-labelledby="layout-designer-style-title"
      className="pointer-events-auto flex max-h-full w-72 max-w-full flex-col rounded-lg border bg-card/95 p-2 shadow-md"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="min-w-0">
          <h2 id="layout-designer-style-title" className="truncate text-sm font-semibold">
            {title}
          </h2>
          <p className="truncate text-xs text-muted-foreground" title={name}>
            {name}
          </p>
        </div>
        <CloseIconButton title={t('common.close')} onClick={onClose} />
      </div>
      <p className="px-1 pt-1 text-xs text-muted-foreground">{hint}</p>
      <div className="mt-1 grid min-h-0 grid-cols-3 gap-1 overflow-y-auto">{tiles}</div>
    </section>
  );
}
