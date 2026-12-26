// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The gestures and keys of the designer, one line each, opened from the
// toolbar's help button. The phone layout lists the touch gestures first.

import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '@/hooks/use-media-query';
import { CloseIconButton } from '@/components/close-icon-button';

const LINES = [
  'modes',
  'frame',
  'place',
  'select',
  'box',
  'move',
  'handles',
  'nudge',
  'actions',
  'group',
  'undo',
  'snap',
  'view',
  'save',
] as const;

/** The touch gestures, first on a phone or tablet. */
const TOUCH_LINES = ['touchView', 'touchSelect', 'touchMove'] as const;

export function DesignerHelp({
  onClose,
  compact = false,
}: {
  onClose: () => void;
  /** The phone layout: its toolbar groups are in More Tools. */
  compact?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const touch = useMediaQuery('(pointer: coarse)') || compact;
  return (
    <section
      data-designer-ui
      aria-labelledby="layout-designer-help-title"
      className="pointer-events-auto max-h-full w-80 max-w-full overflow-y-auto rounded-lg border bg-card/95 p-3 shadow-md"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="layout-designer-help-title" className="text-sm font-semibold">
          {t('layoutDesigner.help.title')}
        </h2>
        <CloseIconButton title={t('common.close')} onClick={onClose} />
      </div>
      <ul className="space-y-1.5 text-xs text-muted-foreground">
        {touch && TOUCH_LINES.map((line) => <li key={line}>{t(`layoutDesigner.help.${line}`)}</li>)}
        {touch && (
          <li>
            {compact ? t('layoutDesigner.help.touchTools') : t('layoutDesigner.paletteHintTouch')}
          </li>
        )}
        {LINES.filter((line) => !touch || line !== 'place').map((line) => (
          <li key={line}>{t(`layoutDesigner.help.${line}`)}</li>
        ))}
      </ul>
    </section>
  );
}
