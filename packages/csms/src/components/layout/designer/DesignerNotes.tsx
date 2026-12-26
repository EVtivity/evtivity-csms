// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The notes over the canvas: warnings, what is not saved, older changes and errors.

import { useTranslation } from 'react-i18next';
import { InfoNote } from '@/components/ui/info-note';
import { Button } from '@/components/ui/button';
import { SaveError } from '@/components/ui/field-error';

interface DesignerNotesProps {
  /** The floor has fewer accessible spaces than its site needs. */
  noAccessible: boolean;
  /** View mode shows changes that are not saved. */
  notSaved: boolean;
  /** The saved design is one this version cannot read. */
  unreadable: boolean;
  saveError: unknown;
  notice: string | null;
  /** Changes made before the layout was saved again, waiting for an answer. */
  older: { onOpen: () => void; onDelete: () => void } | null;
}

export function DesignerNotes({
  noAccessible,
  notSaved,
  unreadable,
  saveError,
  notice,
  older,
}: DesignerNotesProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      {noAccessible && (
        <InfoNote
          tone="warning"
          className="pointer-events-auto rounded-md border border-warning bg-card/95 px-3 py-1.5 shadow-md"
        >
          {t('layoutDesigner.warn.noAccessible')}
        </InfoNote>
      )}
      {notSaved && (
        <InfoNote
          tone="warning"
          className="pointer-events-auto rounded-md border border-warning bg-card/95 px-3 py-1.5 shadow-md"
        >
          {t('layoutDesigner.notSavedView')}
        </InfoNote>
      )}
      {older != null && (
        <div
          role="status"
          className="pointer-events-auto flex max-w-md flex-col gap-2 rounded-md border bg-card/95 px-3 py-2 shadow-md"
        >
          <InfoNote>{t('layoutDesigner.older.text')}</InfoNote>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={older.onOpen}>
              {t('layoutDesigner.older.open')}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={older.onDelete}>
              {t('layoutDesigner.older.delete')}
            </Button>
          </div>
        </div>
      )}
      {unreadable && (
        <InfoNote
          tone="warning"
          className="pointer-events-auto rounded-md border border-warning bg-card/95 px-3 py-1.5 shadow-md"
        >
          {t('layoutDesigner.notice.newerVersion')}
        </InfoNote>
      )}
      {saveError != null && (
        <SaveError
          error={saveError}
          className="pointer-events-auto rounded-md border bg-card/95 px-3 py-1.5 shadow-md"
        />
      )}
      {notice != null && (
        <p
          role="status"
          className="pointer-events-auto rounded-md border bg-card/95 px-3 py-1.5 text-sm shadow-md"
        >
          {notice}
        </p>
      )}
    </>
  );
}
