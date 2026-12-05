// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Save, Send, Trash2 } from 'lucide-react';
import { isUiLanguage, type UiLanguage } from '@evtivity/lib/languages';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SavedMessage, useSavedToast } from '@/components/saved-message';
import { WysiwygEditor } from '@/components/wysiwyg-editor';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { LanguageSelect, LANGUAGES } from '@/components/ui/language-select';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import {
  editorStartTexts,
  LEGAL_DOCUMENTS_KEY,
  placeholdersOf,
  sameTexts,
  type LegalDocumentDetail,
  type LegalTextsView,
} from '@/lib/legal-documents';
import { LegalPublishDialog, type LegalPublishChoice } from './LegalPublishDialog';

interface DraftValues {
  texts: LegalTextsView;
  /** The draft time the editor loaded; a save sends it back. */
  baseUpdatedAt: string | null;
}

const DRAFT_CHANGED = 'LEGAL_DOCUMENT_DRAFT_CHANGED';

/**
 * The draft of one document: its text per language, Save Draft, Discard Draft
 * and Publish. It starts from the stored draft, else the current version,
 * else the built-in template of a system document, else empty texts.
 * Drivers never see a draft.
 */
export function LegalDraftEditor({
  doc,
  documentName,
  canWrite,
  onReload,
}: {
  doc: LegalDocumentDetail;
  /** The document name in the UI language. */
  documentName: string;
  canWrite: boolean;
  onReload: () => Promise<LegalDocumentDetail | undefined>;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const savedToast = useSavedToast();
  const [lang, setLang] = useState<UiLanguage>('en');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [englishMissing, setEnglishMissing] = useState(false);

  const documentPath = `/v1/legal-documents/${encodeURIComponent(doc.key)}`;
  const loaded: DraftValues = { texts: editorStartTexts(doc), baseUpdatedAt: doc.draftUpdatedAt };
  const [values, setValues, takeNextLoad, base] = useLoadedValues(loaded);
  const dirty = !sameTexts(values.texts, base.texts);

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
    void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
  }

  const save = useMutation({
    mutationFn: (sent: DraftValues) =>
      api.put<{ changed: boolean; draftUpdatedAt: string | null }>(`${documentPath}/draft`, {
        texts: sent.texts,
        baseUpdatedAt: sent.baseUpdatedAt,
      }),
    onSuccess: (result, sent) => {
      const next = { texts: sent.texts, baseUpdatedAt: result.draftUpdatedAt };
      takeNextLoad(next);
      setValues((current) => ({ ...current, baseUpdatedAt: result.draftUpdatedAt }));
      invalidate();
    },
  });

  const discard = useMutation({
    mutationFn: () => api.delete(`${documentPath}/draft`),
    onSuccess: () => {
      setConfirmDiscard(false);
      const start = { texts: doc.current?.texts ?? doc.template ?? {}, baseUpdatedAt: null };
      takeNextLoad(start);
      setValues(start);
      invalidate();
    },
  });

  const nextVersion = (doc.currentVersion ?? 0) + 1;
  const publish = useMutation({
    mutationFn: (choice: LegalPublishChoice & { texts: LegalTextsView }) =>
      api.post(`${documentPath}/versions`, {
        ...choice,
        baseUpdatedAt: values.baseUpdatedAt,
        expectedNumber: nextVersion,
      }),
    onError: (err) => {
      // Another user saved, discarded or published since this page loaded: offer the reload.
      if (getApiErrorCode(err) === DRAFT_CHANGED) setPublishing(false);
    },
    onSuccess: (_result, sent) => {
      setPublishing(false);
      const next = { texts: sent.texts, baseUpdatedAt: null };
      takeNextLoad(next);
      setValues(next);
      savedToast();
      invalidate();
    },
  });

  async function reload(): Promise<void> {
    const fresh = await onReload();
    if (fresh != null)
      setValues({ texts: editorStartTexts(fresh), baseUpdatedAt: fresh.draftUpdatedAt });
    save.reset();
    publish.reset();
  }

  const conflict =
    (save.isError && getApiErrorCode(save.error) === DRAFT_CHANGED) ||
    (publish.isError && getApiErrorCode(publish.error) === DRAFT_CHANGED);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('legalDocuments.editor.title')}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {doc.draftUpdatedAt != null
            ? t('legalDocuments.editor.draftSaved', {
                time: formatDateTime(doc.draftUpdatedAt, timezone),
              })
            : t('legalDocuments.editor.noDraft')}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-[180px_1fr]">
          <div className="space-y-1">
            <Label
              htmlFor={`legal-language-${doc.key}`}
              className="mb-2 block text-xs text-muted-foreground"
            >
              {t('settings.language')}
            </Label>
            <LanguageSelect
              id={`legal-language-${doc.key}`}
              className="md:hidden"
              value={lang}
              onChange={(value) => {
                if (isUiLanguage(value)) setLang(value);
              }}
            />
            <div className="hidden space-y-1 md:block">
              {LANGUAGES.map(({ code, label }) => (
                <Button
                  key={code}
                  type="button"
                  variant={lang === code ? 'default' : 'ghost'}
                  size="row"
                  aria-pressed={lang === code}
                  onClick={() => {
                    setLang(code);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <div className="min-w-0 space-y-2">
            <WysiwygEditor
              key={`${doc.key}-${lang}`}
              value={values.texts[lang] ?? ''}
              onChange={(html) => {
                setValues((current) => ({ ...current, texts: { ...current.texts, [lang]: html } }));
                setEnglishMissing(false);
                if (!conflict) save.reset();
              }}
            />
            {lang !== 'en' && (values.texts[lang] ?? '').trim() === '' && (
              <p className="text-xs text-muted-foreground">
                {t('legalDocuments.editor.fallbackEnglish')}
              </p>
            )}
          </div>
        </div>

        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="relative gap-1.5"
              disabled={save.isPending}
              onClick={() => {
                save.mutate(values);
              }}
            >
              <ButtonPendingLabel pending={save.isPending}>
                <span className="inline-flex items-center gap-1.5">
                  <Save className="h-4 w-4" />
                  {t('legalDocuments.editor.saveDraft')}
                </span>
              </ButtonPendingLabel>
            </Button>
            {doc.hasDraft && (
              <Button
                type="button"
                variant="outline"
                className="gap-1.5"
                onClick={() => {
                  setConfirmDiscard(true);
                }}
              >
                <Trash2 className="h-4 w-4" />
                {t('legalDocuments.editor.discardDraft')}
              </Button>
            )}
            <Button
              type="button"
              className="gap-1.5"
              onClick={() => {
                if ((values.texts['en'] ?? '').trim() === '') {
                  setEnglishMissing(true);
                  return;
                }
                publish.reset();
                setPublishing(true);
              }}
            >
              <Send className="h-4 w-4" />
              {t('legalDocuments.editor.publish')}
            </Button>
            {save.isSuccess && !dirty && <SavedMessage />}
            {dirty && (
              <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
            )}
          </div>
        )}
        {englishMissing && (
          <p className="text-sm text-destructive">{t('legalDocuments.editor.englishRequired')}</p>
        )}
        {conflict && (
          <div className="flex flex-wrap items-center gap-2" data-testid="legal-draft-conflict">
            <p className="text-sm text-destructive">{t('errors.LEGAL_DOCUMENT_DRAFT_CHANGED')}</p>
            <Button
              type="button"
              variant="outline"
              className="gap-1.5"
              onClick={() => {
                void reload();
              }}
            >
              <RefreshCw className="h-4 w-4" />
              {t('legalDocuments.editor.reload')}
            </Button>
          </div>
        )}
        {save.isError && !conflict && (
          <p className="text-sm text-destructive">{getErrorMessage(save.error, t)}</p>
        )}

        <ConfirmDialog
          open={confirmDiscard}
          onOpenChange={setConfirmDiscard}
          title={t('legalDocuments.editor.discardTitle')}
          description={t('legalDocuments.editor.discardDescription')}
          confirmLabel={t('legalDocuments.editor.discardDraft')}
          confirmIcon={<Trash2 className="h-4 w-4" />}
          isPending={discard.isPending}
          onConfirm={() => {
            discard.mutate();
            return false;
          }}
        >
          {discard.isError && (
            <p className="text-sm text-destructive">{getErrorMessage(discard.error, t)}</p>
          )}
        </ConfirmDialog>
        <LegalPublishDialog
          open={publishing}
          onOpenChange={setPublishing}
          documentKey={doc.key}
          documentName={documentName}
          nextVersion={nextVersion}
          placeholders={placeholdersOf(values.texts)}
          isPending={publish.isPending}
          error={publish.isError ? getErrorMessage(publish.error, t) : null}
          onPublish={(choice) => {
            publish.mutate({ ...choice, texts: values.texts });
          }}
        />
      </CardContent>
    </Card>
  );
}
