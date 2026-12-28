// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The questions of the site layout designer: discard, older changes over newer ones, a redraw (regenerate, a type
// change, layout values) with what it removes, a deleted floor, and a save over the version of another user.

import { useTranslation } from 'react-i18next';
import { InfoNote } from '@/components/ui/info-note';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { typeChangeNotes } from './type-change-notes';
import type { Lost, LostCounts, LostNoun } from './keep-drawn';
import type { Redraw } from './use-design-draft';
import type { DesignerSite } from './designer-site';
import type { ChargerPlacement } from '@evtivity/lib/site-layout';

export type Confirm =
  | { kind: 'reset' }
  | { kind: 'stale' }
  /** Older changes opened over the unsaved changes made since. */
  | { kind: 'older' }
  | { kind: 'deleteFloor'; index: number }
  /** The site drawn again, with what cannot stay. */
  | { kind: 'redraw'; redraw: Redraw; lost: Lost };

/** The texts of a confirm: `layoutDesigner.confirm.<key>Title` and so on. */
function textKey(confirm: Confirm | null) {
  if (confirm == null) return 'reset';
  return confirm.kind === 'redraw' ? confirm.redraw.kind : confirm.kind;
}

interface DesignerConfirmProps {
  confirm: Confirm | null;
  site: DesignerSite;
  /** The charger placement the layout is drawn with. */
  placement: ChargerPlacement;
  onClose: () => void;
  onConfirm: (confirm: Confirm) => void;
  /** The other answer to a newer version: open it and drop the own changes. */
  onOpenTheirs: () => void;
}

export function DesignerConfirm({
  confirm,
  site,
  placement,
  onClose,
  onConfirm,
  onOpenTheirs,
}: DesignerConfirmProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const confirmKey = textKey(confirm);
  const redraw = confirm?.kind === 'redraw' ? confirm : null;
  const type = redraw?.redraw.kind === 'type' ? redraw.redraw.type : null;
  const list = (counts: LostCounts): string | null => {
    const items = (Object.entries(counts) as Array<[LostNoun, number]>).map(([noun, count]) =>
      t(`layoutDesigner.lost.${noun}`, { count }),
    );
    if (items.length === 0) return null;
    return new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(items);
  };
  const removed = redraw == null ? null : list(redraw.lost.removed);
  const putBack = redraw == null ? null : list(redraw.lost.putBack);
  return (
    <ConfirmDialog
      open={confirm != null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(`layoutDesigner.confirm.${confirmKey}Title`)}
      description={t(`layoutDesigner.confirm.${confirmKey}Description`, {
        type: type != null ? t(`layoutDesigner.siteTypes.${type}`) : undefined,
      })}
      confirmLabel={t(`layoutDesigner.confirm.${confirmKey}Confirm`)}
      alternative={
        confirm?.kind === 'stale'
          ? {
              label: t('layoutDesigner.confirm.staleOpen'),
              onClick: onOpenTheirs,
            }
          : undefined
      }
      variant={
        confirm?.kind === 'stale' || (redraw != null && removed == null) ? 'default' : 'destructive'
      }
      onConfirm={() => {
        if (confirm != null) onConfirm(confirm);
        onClose();
      }}
    >
      {removed != null && (
        <InfoNote tone="warning">
          {t('layoutDesigner.confirm.removes', { items: removed })}
        </InfoNote>
      )}
      {putBack != null && (
        <InfoNote tone="warning">
          {t('layoutDesigner.confirm.putsBack', { items: putBack })}
        </InfoNote>
      )}
      {type != null &&
        typeChangeNotes(site, type, placement).map((note) => (
          <InfoNote key={note} tone="warning">
            {t(`layoutDesigner.confirm.${note}`, {
              type: t(`layoutDesigner.siteTypes.${type}`),
            })}
          </InfoNote>
        ))}
    </ConfirmDialog>
  );
}
