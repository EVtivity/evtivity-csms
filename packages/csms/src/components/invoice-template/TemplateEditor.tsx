// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import {
  splitTemplateCodesByLanguage,
  templateSaveProblems,
  templateSaveWarnings,
} from '@evtivity/lib/invoice-template-rules';
import type { TemplateCodesByLanguage } from '@evtivity/lib/invoice-template-rules';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { Alert } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { TabPanel } from '@/components/ui/tab-panel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { LG_MEDIA_QUERY, useMediaQuery } from '@/hooks/use-media-query';
import { ApiError, api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import {
  INVOICE_TEMPLATES_KEY,
  LETTERHEAD_MARGIN_INVALID,
  describeTemplateCode,
  templateProblems,
} from '@/lib/invoice-templates';
import type { InvoiceTemplateDetail } from '@/lib/invoice-templates';
import { BlockList } from './BlockList';
import { ColumnList } from './ColumnList';
import { DescriptionPartsField } from './DescriptionPartsField';
import { EditorSectionCard } from './EditorSectionCard';
import { countBySection, sectionOfCode, type EditorSection } from './editor-sections';
import {
  InvoiceLanguagePicker,
  languageIssueCounts,
  otherLanguagesWith,
} from './InvoiceLanguagePicker';
import { LabelsFields, uiInvoiceLanguage } from './LabelsFields';
import { LivePdfPreview } from './LivePdfPreview';
import { NumberingFields } from './NumberingFields';
import { PageNumberField } from './PageNumberField';
import { PreviewSourcePicker, usePreviewSource } from './PreviewSourcePicker';
import { RecipientFieldsList } from './RecipientFieldsList';
import { RulesChecklist } from './RulesChecklist';
import { RulesProfileField } from './RulesProfileField';
import { SellerFieldsList } from './SellerFieldsList';
import { StyleFields } from './StyleFields';
import { TextsFields } from './TextsFields';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Props {
  template: InvoiceTemplateDetail;
  canWrite: boolean;
}

interface Draft {
  name: string;
  document: InvoiceTemplateDocument;
  letterheadSha256: string | null;
  /**
   * What is typed in a field and the document cannot hold, by its problem code. The document
   * keeps the older value, so an entry stops Save and the field shows the typed text.
   */
  refused: Record<string, string>;
}

function draftOf(template: InvoiceTemplateDetail): Draft {
  return {
    name: template.name,
    document: template.currentRevision.document,
    letterheadSha256: template.currentRevision.letterheadSha256,
    refused: {},
  };
}

function CodeList({
  codes,
  title,
  tone,
  otherLanguages = '',
  testId = tone === 'destructive' ? 'template-problems' : 'template-warnings',
}: {
  codes: string[];
  title: string;
  tone: 'destructive' | 'warning';
  /** The other invoice languages with codes of this kind, named with their counts. */
  otherLanguages?: string;
  testId?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const list = (
    <div className="min-w-0 space-y-1">
      <p className="font-medium">{title}</p>
      {codes.length > 0 && (
        <ul className="list-disc pl-4">
          {codes.map((code) => (
            <li key={code}>{describeTemplateCode(code, t)}</li>
          ))}
        </ul>
      )}
      {otherLanguages !== '' && (
        <p data-testid={`${testId}-other-languages`}>
          {t(
            tone === 'destructive'
              ? 'invoiceTemplates.languagePicker.otherProblems'
              : 'invoiceTemplates.languagePicker.otherWarnings',
            { languages: otherLanguages },
          )}
        </p>
      )}
    </div>
  );
  return tone === 'destructive' ? (
    <Alert variant="destructive" className="items-start" data-testid={testId}>
      <AlertCircle className="mt-0.5 h-4 w-4" />
      {list}
    </Alert>
  ) : (
    <Alert variant="warning" className="items-start" data-testid={testId}>
      <AlertTriangle className="mt-0.5 h-4 w-4" />
      {list}
    </Alert>
  );
}

/** The codes the editor shows for the picked language: the language-free ones and its own. */
function codesFor(split: TemplateCodesByLanguage, language: InvoiceLanguage): string[] {
  return [...split.general, ...split.byLanguage[language]];
}

/**
 * The template editor: the whole document as a draft, saved as a new
 * revision. Problems the save rules find block Save; warnings do not. The live
 * preview renders the draft beside the form from `lg`, behind a tab below it.
 * One invoice language picker (at the top and in the preview header) drives
 * every per-language field and the preview; the problems and warnings of the
 * other languages show as counts in the pickers and under the lists.
 */
export function TemplateEditor({ template, canWrite }: Props): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { currency } = useCompanyCurrency();
  const wide = useMediaQuery(LG_MEDIA_QUERY);
  const [pane, setPane] = useState('edit');
  // The invoice language follows the UI language until the user picks one.
  const [pickedLanguage, setLanguage] = useState<InvoiceLanguage | null>(null);
  const language = pickedLanguage ?? uiInvoiceLanguage(i18n.language);
  const baseline = draftOf(template);
  const [draft, setDraft, takeNextLoad, base] = useLoadedValues<Draft>(baseline, undefined, {
    recordId: template.id,
  });
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // Column width problems the server measured on the last live preview render.
  const [previewProblems, setPreviewProblems] = useState<string[]>([]);
  const preview = usePreviewSource();
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const save = useMutation({
    // The API saves the differences from the loaded template (`base`) on top of
    // the current revision: what another user saved meanwhile stays.
    mutationFn: () => {
      const named = template.isSystem ? undefined : draft.name.trim();
      return api.put<InvoiceTemplateDetail>(`/v1/invoice-templates/${template.id}`, {
        ...(named != null ? { name: named } : {}),
        document: draft.document,
        letterheadSha256: draft.letterheadSha256,
        base: {
          ...(named != null ? { name: base.name } : {}),
          document: base.document,
          letterheadSha256: base.letterheadSha256,
        },
      });
    },
    onSuccess: (saved) => {
      takeNextLoad(draft);
      queryClient.setQueryData([...INVOICE_TEMPLATES_KEY, template.id], saved);
      void queryClient.invalidateQueries({ queryKey: INVOICE_TEMPLATES_KEY });
    },
    onError: (err) => {
      // A save the server refused opens the sections that hold its problems.
      const refused = err instanceof ApiError ? templateProblems(err.body) : null;
      if (refused != null) openSectionsOf(refused.map(sectionOfCode));
    },
  });

  const update = (next: Partial<Draft>): void => {
    setDraft((prev) => ({ ...prev, ...next }));
    save.reset();
  };
  const setDocument = (document: InvoiceTemplateDocument): void => {
    update({ document });
  };

  const setRefused = (code: string, text: string | null): void => {
    setDraft((prev) => {
      const others = Object.entries(prev.refused).filter(([key]) => key !== code);
      return {
        ...prev,
        refused: Object.fromEntries(text == null ? others : [...others, [code, text]]),
      };
    });
    save.reset();
  };

  const nameError = template.isSystem
    ? null
    : draft.name.trim() === ''
      ? t('invoiceTemplates.nameRequired')
      : draft.name.trim().length > 100
        ? t('validation.maxLength', { max: 100 })
        : null;
  const facts = {
    zeroRateTariffActive: template.zeroRateInUse,
    currency: template.companyCurrency,
  };
  // The margin fields show with a letterhead only; another user may have removed it.
  const refusedCodes = Object.keys(draft.refused).filter(
    (code) => draft.letterheadSha256 != null || !code.startsWith(`${LETTERHEAD_MARGIN_INVALID}:`),
  );
  const problems = [
    ...new Set([
      ...refusedCodes,
      ...templateSaveProblems(
        draft.document,
        draft.letterheadSha256 != null,
        template.companyCountry,
        facts,
      ),
    ]),
  ];
  const warnings = templateSaveWarnings(draft.document, template.companyCountry, facts);
  const serverProblems = save.error instanceof ApiError ? templateProblems(save.error.body) : null;
  const disabled = !canWrite || template.archivedAt != null;
  const problemSplit = splitTemplateCodesByLanguage(problems, draft.document);
  const warningSplit = splitTemplateCodesByLanguage(warnings, draft.document);
  const serverSplit =
    serverProblems == null ? null : splitTemplateCodesByLanguage(serverProblems, draft.document);
  const counts = languageIssueCounts(
    splitTemplateCodesByLanguage(
      [...new Set([...problems, ...(serverProblems ?? [])])],
      draft.document,
    ),
    warningSplit,
  );
  const otherProblems = otherLanguagesWith('problems', counts, language, t);
  const otherWarnings = otherLanguagesWith('warnings', counts, language, t);
  const shownPreviewProblems = previewProblems.filter((p) => !(serverProblems ?? []).includes(p));

  // Every section starts closed on each visit; its header marks the problems
  // and warnings of the picked language, so a closed section hides none.
  const [openSections, setOpenSections] = useState<ReadonlySet<EditorSection>>(new Set());
  const languageProblems = [
    ...new Set([
      ...codesFor(problemSplit, language),
      ...(serverSplit == null ? [] : codesFor(serverSplit, language)),
      ...previewProblems,
    ]),
  ];
  const problemCounts = countBySection(languageProblems);
  const warningCounts = countBySection(codesFor(warningSplit, language));
  const openSectionsOf = (sections: readonly (EditorSection | null)[]): void => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      for (const section of sections) if (section != null) next.add(section);
      return next;
    });
  };
  const sectionProps = (
    id: EditorSection,
  ): {
    id: EditorSection;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    problems: number;
    warnings: number;
    disabled: boolean;
  } => ({
    id,
    disabled,
    open: openSections.has(id),
    onOpenChange: (open) => {
      setOpenSections((prev) => {
        const next = new Set(prev);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      });
    },
    problems: problemCounts[id] ?? 0,
    warnings: warningCounts[id] ?? 0,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (nameError != null || problems.length > 0) {
      // A refused save opens the sections that hold its problems.
      openSectionsOf([
        ...(nameError != null ? (['style'] as const) : []),
        ...codesFor(problemSplit, language).map(sectionOfCode),
      ]);
      return;
    }
    save.mutate();
  }

  const form = (
    <form onSubmit={handleSubmit} noValidate className="min-w-0 space-y-6">
      <Card data-keeps-values="">
        <CardHeader>
          <CardTitle>{t('invoiceTemplates.languagePicker.title')}</CardTitle>
          <CardDescription id="invoice-template-language-help">
            {t('invoiceTemplates.languagePicker.help')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <InvoiceLanguagePicker
            id="invoice-template-language"
            value={language}
            onChange={setLanguage}
            counts={counts}
            describedBy="invoice-template-language-help"
          />
        </CardContent>
      </Card>
      <div className="min-w-0 space-y-6">
        <EditorSectionCard
          {...sectionProps('style')}
          title={t('invoiceTemplates.sections.style')}
          description={t('invoiceTemplates.revisionValue', {
            revision: template.currentRevision.revision,
          })}
        >
          {!template.isSystem && (
            <FormField
              id="invoice-template-name"
              label={t('invoiceTemplates.name')}
              error={hasSubmitted && nameError != null ? nameError : undefined}
            >
              <Input
                id="invoice-template-name"
                value={draft.name}
                onChange={(e) => {
                  update({ name: e.target.value });
                }}
              />
            </FormField>
          )}
          <StyleFields
            document={draft.document}
            onChange={setDocument}
            letterheadSha256={draft.letterheadSha256}
            onLetterheadChange={(sha) => {
              update({ letterheadSha256: sha });
            }}
            language={language}
            currency={currency ?? 'EUR'}
            refused={draft.refused}
            onRefused={setRefused}
            disabled={disabled}
          />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('rules')}
          title={t('invoiceTemplates.sections.rules')}
          description={t('invoiceTemplates.sections.rulesHelp')}
        >
          <RulesProfileField
            document={draft.document}
            companyCountry={template.companyCountry}
            onChange={setDocument}
            disabled={disabled}
          />
          <RulesChecklist
            document={draft.document}
            companyCountry={template.companyCountry}
            facts={facts}
          />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('blocks')}
          title={t('invoiceTemplates.sections.blocks')}
          description={t('invoiceTemplates.sections.blocksHelp')}
        >
          <BlockList document={draft.document} onChange={setDocument} disabled={disabled} />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('columns')}
          title={t('invoiceTemplates.sections.columns')}
          description={t('invoiceTemplates.sections.columnsHelp')}
          // Each field of the list is turned off on its own: a reader opens the format of a column.
          disabled={false}
        >
          <ColumnList
            document={draft.document}
            onChange={setDocument}
            language={language}
            problems={problems}
            disabled={disabled}
          />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('descriptionParts')}
          title={t('invoiceTemplates.sections.descriptionParts')}
          description={t('invoiceTemplates.sections.descriptionPartsHelp')}
        >
          <DescriptionPartsField
            document={draft.document}
            onChange={setDocument}
            problems={problems}
            disabled={disabled}
          />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('sellerFields')}
          title={t('invoiceTemplates.sections.sellerFields')}
          description={t('invoiceTemplates.sections.sellerFieldsHelp')}
        >
          <SellerFieldsList document={draft.document} onChange={setDocument} disabled={disabled} />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('recipientFields')}
          title={t('invoiceTemplates.sections.recipientFields')}
          description={t('invoiceTemplates.sections.recipientFieldsHelp')}
        >
          <RecipientFieldsList
            document={draft.document}
            onChange={setDocument}
            disabled={disabled}
          />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('pageNumber')}
          title={t('invoiceTemplates.sections.pageNumber')}
        >
          <PageNumberField document={draft.document} onChange={setDocument} disabled={disabled} />
        </EditorSectionCard>
        <EditorSectionCard
          {...sectionProps('numbering')}
          title={t('invoiceTemplates.sections.numbering')}
          description={t('invoiceTemplates.sections.numberingHelp')}
        >
          <NumberingFields
            document={draft.document}
            onChange={setDocument}
            templateId={template.id}
            disabled={disabled}
          />
        </EditorSectionCard>
        <EditorSectionCard {...sectionProps('texts')} title={t('invoiceTemplates.sections.texts')}>
          <TextsFields
            document={draft.document}
            onChange={setDocument}
            language={language}
            refused={draft.refused}
            onRefused={setRefused}
            problems={problems}
            disabled={disabled}
          />
          <div className="space-y-2">
            <h3 className="text-base font-semibold">{t('invoiceTemplates.sections.labels')}</h3>
            <p className="text-xs text-muted-foreground">
              {t('invoiceTemplates.sections.labelsHelp')}
            </p>
            <LabelsFields
              document={draft.document}
              onChange={setDocument}
              language={language}
              problems={problems}
              disabled={disabled}
            />
          </div>
        </EditorSectionCard>
      </div>
      {hasSubmitted && problems.length > 0 && (
        <CodeList
          codes={codesFor(problemSplit, language)}
          title={t('invoiceTemplates.problemsTitle')}
          tone="destructive"
          otherLanguages={otherProblems}
        />
      )}
      {serverSplit != null && (
        <CodeList
          codes={codesFor(serverSplit, language)}
          title={t('invoiceTemplates.problemsTitle')}
          tone="destructive"
          otherLanguages={otherProblems}
        />
      )}
      {shownPreviewProblems.length > 0 && (
        <CodeList
          codes={shownPreviewProblems}
          title={t('invoiceTemplates.previewProblemsTitle')}
          tone="destructive"
          testId="template-preview-problems"
        />
      )}
      {warnings.length > 0 && (
        <CodeList
          codes={codesFor(warningSplit, language)}
          title={t('invoiceTemplates.warningsTitle')}
          tone="warning"
          otherLanguages={otherWarnings}
        />
      )}
      {save.isError && serverProblems == null && (
        <SaveError>{getErrorMessage(save.error, t, 'invoiceTemplates.saveFailed')}</SaveError>
      )}
      {!disabled && (
        <div className="flex flex-wrap items-center gap-3">
          <SaveButton
            access="settings.invoiceTemplates:write"
            isPending={save.isPending}
            disabled={!dirty || save.isPending}
          />
          {dirty && <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>}
          {save.isSuccess && !dirty && <SavedMessage />}
        </div>
      )}
    </form>
  );

  const previewPane = (
    <TabPanel title={t('invoiceTemplates.preview.title')} bodyClassName="space-y-4">
      <PreviewSourcePicker
        state={preview}
        languagePicker={
          <InvoiceLanguagePicker
            id="invoice-preview-language"
            value={language}
            onChange={setLanguage}
            counts={counts}
          />
        }
      />
      <LivePdfPreview
        onProblems={setPreviewProblems}
        request={
          preview.source == null
            ? null
            : {
                document: draft.document,
                language,
                letterheadSha256: draft.letterheadSha256,
                ...preview.source,
              }
        }
      />
    </TabPanel>
  );

  if (wide) {
    return (
      <div className="grid grid-cols-2 items-start gap-6">
        {form}
        {/* The layout's main scrolls the page; the preview pins to its top and scrolls its own pages. */}
        <div
          className="sticky top-0 -mt-6 max-h-dvh overflow-y-auto py-6"
          data-testid="template-preview-column"
        >
          {previewPane}
        </div>
      </div>
    );
  }
  return (
    <Tabs value={pane} onValueChange={setPane}>
      <TabsList>
        <TabsTrigger value="edit">{t('invoiceTemplates.tabs.edit')}</TabsTrigger>
        <TabsTrigger value="preview">{t('invoiceTemplates.tabs.preview')}</TabsTrigger>
      </TabsList>
      <TabsContent value="edit" keepMounted>
        {form}
      </TabsContent>
      <TabsContent value="preview">{previewPane}</TabsContent>
    </Tabs>
  );
}
