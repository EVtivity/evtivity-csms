// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Send, AlertTriangle } from 'lucide-react';
import {
  LEGAL_CHANGE_NOTE_MAX_LENGTH,
  type LegalDocumentKey,
  type LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { Radio } from '@/components/ui/radio';
import { Textarea } from '@/components/ui/textarea';
import { LegalImpactNotice } from './LegalImpactNotice';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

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
  requirement,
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
  /** What the document asks of drivers: with none, no version asks anybody. */
  requirement: LegalRequirement;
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
  // No driver has answered a document without a version: the first one asks them whatever the choice.
  const firstVersion = nextVersion === 1;
  const asksDrivers = requirement !== 'none' && (requiresRenewal || firstVersion);

  // Every opening starts empty. The page also closes the dialog itself (after a publish).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setChangeNote('');
    setRequiresRenewal(true);
    setHasSubmitted(false);
    setPlaceholdersConfirmed(false);
  }

  const noteError =
    changeNote.trim() === ''
      ? t('validation.required')
      : changeNote.length > LEGAL_CHANGE_NOTE_MAX_LENGTH
        ? t('validation.maxLength', { max: LEGAL_CHANGE_NOTE_MAX_LENGTH })
        : null;

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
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
      <FormField
        id="legal-change-note"
        label={t('legalDocuments.publish.changeNote')}
        help={t('legalDocuments.publish.changeNoteHelp')}
        error={hasSubmitted && noteError != null ? noteError : undefined}
      >
        <Textarea
          id="legal-change-note"
          rows={3}
          value={changeNote}
          onChange={(e) => {
            setChangeNote(e.target.value);
          }}
        />
      </FormField>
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
            {t(
              firstVersion
                ? 'legalDocuments.publish.renewalRequiredFirst'
                : 'legalDocuments.publish.renewalRequired',
            )}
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
          <Label htmlFor="legal-renewal-minor">
            {t(
              firstVersion
                ? 'legalDocuments.versions.renewalMinor'
                : 'legalDocuments.publish.renewalMinor',
            )}
          </Label>
        </div>
      </fieldset>
      {open && (
        <LegalImpactNotice
          documentKey={documentKey}
          change={{ kind: 'publish', requiresRenewal }}
          asksDrivers={asksDrivers}
          firstVersion={firstVersion}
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
            <CheckboxField
              id="legal-confirm-placeholders"
              label={t('legalDocuments.placeholders.confirm')}
              labelClassName="font-normal"
              checked={placeholdersConfirmed}
              aria-invalid={hasSubmitted && !placeholdersConfirmed}
              onChange={(e) => {
                setPlaceholdersConfirmed(e.target.checked);
              }}
            />
            {hasSubmitted && !placeholdersConfirmed && (
              <FieldError>{t('legalDocuments.placeholders.confirmRequired')}</FieldError>
            )}
          </AlertDescription>
        </Alert>
      )}
      {error != null && <FieldError>{error}</FieldError>}
    </ConfirmDialog>
  );
}
