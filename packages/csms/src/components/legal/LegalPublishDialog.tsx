// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Send, AlertTriangle } from 'lucide-react';
import { LEGAL_CHANGE_NOTE_MAX_LENGTH, type LegalDocumentKey } from '@evtivity/lib/legal-documents';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { Radio } from '@/components/ui/radio';
import { Textarea } from '@/components/ui/textarea';
import { LegalImpactNotice } from './LegalImpactNotice';

export interface LegalPublishChoice {
  changeNote: string;
  requiresRenewal: boolean;
  /** Set when the text holds template placeholders and the admin confirmed them. */
  confirmPlaceholders?: true;
}

/**
 * The confirmation before a version goes out: the document, the new version
 * number, the required change note, the renewal choice and what it does to drivers.
 */
export function LegalPublishDialog({
  open,
  onOpenChange,
  documentKey,
  documentName,
  nextVersion,
  placeholders,
  isPending,
  error,
  onPublish,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentKey: LegalDocumentKey;
  /** The document name in the UI language. */
  documentName: string;
  nextVersion: number;
  /** The template placeholders the text to publish still holds (OD-5). */
  placeholders: readonly string[];
  isPending: boolean;
  error: string | null;
  onPublish: (choice: LegalPublishChoice) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [changeNote, setChangeNote] = useState('');
  const [requiresRenewal, setRequiresRenewal] = useState(true);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [placeholdersConfirmed, setPlaceholdersConfirmed] = useState(false);
  const needsPlaceholderConfirm = placeholders.length > 0;

  const noteError =
    changeNote.trim() === ''
      ? t('validation.required')
      : changeNote.length > LEGAL_CHANGE_NOTE_MAX_LENGTH
        ? t('validation.maxLength', { max: LEGAL_CHANGE_NOTE_MAX_LENGTH })
        : null;

  function changeOpen(next: boolean): void {
    if (!next) {
      setChangeNote('');
      setRequiresRenewal(true);
      setHasSubmitted(false);
      setPlaceholdersConfirmed(false);
    }
    onOpenChange(next);
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={changeOpen}
      title={t('legalDocuments.publish.title')}
      description={t('legalDocuments.publish.description', {
        document: documentName,
        version: nextVersion,
      })}
      confirmLabel={t('legalDocuments.publish.confirm')}
      confirmIcon={<Send className="h-4 w-4" />}
      variant="default"
      asForm
      isPending={isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (noteError != null) return false;
        if (needsPlaceholderConfirm && !placeholdersConfirmed) return false;
        onPublish({
          changeNote: changeNote.trim(),
          requiresRenewal,
          ...(needsPlaceholderConfirm ? { confirmPlaceholders: true as const } : {}),
        });
        return false;
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="legal-change-note">{t('legalDocuments.publish.changeNote')}</Label>
        <Textarea
          id="legal-change-note"
          rows={3}
          value={changeNote}
          aria-invalid={hasSubmitted && noteError != null}
          aria-describedby="legal-change-note-help"
          className={hasSubmitted && noteError != null ? 'border-destructive' : ''}
          onChange={(e) => {
            setChangeNote(e.target.value);
          }}
        />
        {hasSubmitted && noteError != null && (
          <p className="text-sm text-destructive">{noteError}</p>
        )}
        <p id="legal-change-note-help" className="text-xs text-muted-foreground">
          {t('legalDocuments.publish.changeNoteHelp')}
        </p>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('legalDocuments.publish.renewal')}</legend>
        <div className="flex items-center gap-2">
          <Radio
            id="legal-renewal-required"
            name="legal-renewal"
            checked={requiresRenewal}
            onChange={() => {
              setRequiresRenewal(true);
            }}
          />
          <Label htmlFor="legal-renewal-required">
            {t('legalDocuments.publish.renewalRequired')}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Radio
            id="legal-renewal-minor"
            name="legal-renewal"
            checked={!requiresRenewal}
            onChange={() => {
              setRequiresRenewal(false);
            }}
          />
          <Label htmlFor="legal-renewal-minor">{t('legalDocuments.publish.renewalMinor')}</Label>
        </div>
      </fieldset>
      {open && (
        <LegalImpactNotice
          documentKey={documentKey}
          change={{ kind: 'publish', requiresRenewal }}
          asksDrivers={requiresRenewal}
        />
      )}
      {needsPlaceholderConfirm && (
        <Alert variant="warning" data-testid="legal-publish-placeholders">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="space-y-2">
            <p>{t('legalDocuments.placeholders.publishWarning')}</p>
            <ul className="list-disc pl-5">
              {placeholders.map((token) => (
                <li key={token}>
                  <code>{token}</code>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-2">
              <Checkbox
                id="legal-confirm-placeholders"
                checked={placeholdersConfirmed}
                aria-invalid={hasSubmitted && !placeholdersConfirmed}
                onChange={(e) => {
                  setPlaceholdersConfirmed(e.target.checked);
                }}
              />
              <Label htmlFor="legal-confirm-placeholders" className="font-normal">
                {t('legalDocuments.placeholders.confirm')}
              </Label>
            </div>
            {hasSubmitted && !placeholdersConfirmed && (
              <p className="text-sm text-destructive">
                {t('legalDocuments.placeholders.confirmRequired')}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}
      {error != null && <p className="text-sm text-destructive">{error}</p>}
    </ConfirmDialog>
  );
}
