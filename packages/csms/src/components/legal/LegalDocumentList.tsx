// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive } from 'lucide-react';
import { LEGAL_DOCUMENT_ACTIVE_LIMIT } from '@evtivity/lib/legal-documents';
import { CreateButton } from '@/components/create-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { RestoreIconButton } from '@/components/restore-icon-button';
import { RetireIconButton } from '@/components/retire-icon-button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Collapsible } from '@/components/ui/collapsible';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentName,
  legalDocumentPath,
  type LegalDocumentSummary,
} from '@/lib/legal-documents';
import { LegalDocumentAddDialog } from './LegalDocumentAddDialog';
import { LegalDocumentUnarchiveDialog } from './LegalDocumentUnarchiveDialog';
import { SaveError } from '@/components/ui/field-error';

/**
 * Every legal document: the active ones in the order drivers see them, with
 * Add Document, the order buttons and Archive, then the archived ones behind
 * a closed disclosure with Unarchive. A row opens the document's page.
 */
export function LegalDocumentList({
  documents,
  canWrite,
}: {
  documents: readonly LegalDocumentSummary[];
  canWrite: boolean;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const onOpen = (key: string): void => {
    void navigate(legalDocumentPath(key));
  };
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [archiving, setArchiving] = useState<LegalDocumentSummary | null>(null);
  const [unarchiving, setUnarchiving] = useState<LegalDocumentSummary | null>(null);
  const active = documents.filter((doc) => doc.archivedAt == null);
  const archived = documents.filter((doc) => doc.archivedAt != null);
  const atLimit = active.length >= LEGAL_DOCUMENT_ACTIVE_LIMIT;
  const nameOf = (doc: LegalDocumentSummary): string =>
    legalDocumentName(doc.names, i18n.language, doc.key);

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
    void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
  }

  const reorder = useMutation({
    // One document moves in the order stored now: a move another user made stays.
    mutationFn: (move: { key: string; by: -1 | 1 }) =>
      api.put('/v1/legal-documents/order', { move }),
    onSettled: invalidate,
  });

  const archive = useMutation({
    mutationFn: (key: string) =>
      api.post(`/v1/legal-documents/${encodeURIComponent(key)}/archive`, {}),
    onSuccess: () => {
      setArchiving(null);
      invalidate();
    },
  });

  function move(key: string, by: -1 | 1): void {
    reorder.mutate({ key, by });
  }

  const stop = (e: React.MouseEvent): void => {
    e.stopPropagation();
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          variant="actions"
          title={t('legalDocuments.documents.title')}
          description={t('legalDocuments.description')}
          actions={
            canWrite && (
              <DisabledWithReason
                reason={t('legalDocuments.documents.limitReached')}
                active={atLimit}
              >
                <CreateButton
                  access={canWrite}
                  label={t('legalDocuments.documents.add')}
                  disabled={atLimit}
                  testId="legal-add-document"
                  onClick={() => {
                    setAdding(true);
                  }}
                />
              </DisabledWithReason>
            )
          }
        />
        <CardContent className="space-y-4">
          {canWrite && atLimit && (
            <p className="text-sm text-muted-foreground" data-testid="legal-limit-note">
              {t('legalDocuments.documents.limitReached')}
            </p>
          )}
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('legalDocuments.documents.key')}</TableHead>
                  <TableHead>{t('legalDocuments.requirement.label')}</TableHead>
                  <TableHead>{t('legalDocuments.documents.currentVersion')}</TableHead>
                  {canWrite && <TableHead>{t('common.actions')}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {active.map((doc, index) => (
                  <TableRow
                    key={doc.key}
                    className="cursor-pointer"
                    data-testid={`legal-document-row-${doc.key}`}
                    onClick={() => {
                      onOpen(doc.key);
                    }}
                  >
                    <TableCell className="font-medium text-link">
                      {nameOf(doc)}
                      {doc.hasDraft && (
                        <>
                          {' '}
                          <Badge variant="warning">
                            {t('legalDocuments.documents.draftBadge')}
                          </Badge>
                        </>
                      )}
                    </TableCell>
                    <TableCell data-testid="row-click-target">{doc.key}</TableCell>
                    <TableCell>
                      {t(`legalDocuments.requirement.options.${doc.requirement}`)}
                    </TableCell>
                    <TableCell>
                      {doc.currentVersion == null
                        ? t('legalDocuments.documents.notPublished')
                        : t('legalDocuments.versions.versionNumber', {
                            number: doc.currentVersion,
                          })}
                    </TableCell>
                    {canWrite && (
                      <TableCell onClick={stop}>
                        <div className="flex items-center gap-1">
                          <MoveUpIconButton
                            title={t('legalDocuments.documents.moveUp')}
                            disabled={reorder.isPending || index === 0}
                            onClick={() => {
                              move(doc.key, -1);
                            }}
                          />
                          <MoveDownIconButton
                            title={t('legalDocuments.documents.moveDown')}
                            disabled={reorder.isPending || index === active.length - 1}
                            onClick={() => {
                              move(doc.key, 1);
                            }}
                          />
                          {!doc.system && (
                            <RetireIconButton
                              access={canWrite}
                              title={t('legalDocuments.documents.archive')}
                              onClick={() => {
                                archive.reset();
                                setArchiving(doc);
                              }}
                            />
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {reorder.isError && <SaveError error={reorder.error} />}
        </CardContent>
      </Card>

      {archived.length > 0 && (
        <Collapsible
          title={t('legalDocuments.documents.archivedTitle')}
          summary={t('legalDocuments.documents.archivedCount', { count: archived.length })}
          data-testid="legal-archived-documents"
        >
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('legalDocuments.documents.key')}</TableHead>
                  <TableHead>{t('legalDocuments.documents.currentVersion')}</TableHead>
                  {canWrite && <TableHead>{t('common.actions')}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {archived.map((doc) => (
                  <TableRow
                    key={doc.key}
                    className="cursor-pointer"
                    data-testid={`legal-archived-row-${doc.key}`}
                    onClick={() => {
                      onOpen(doc.key);
                    }}
                  >
                    <TableCell className="font-medium text-link">{nameOf(doc)}</TableCell>
                    <TableCell data-testid="row-click-target">{doc.key}</TableCell>
                    <TableCell>
                      {doc.currentVersion == null
                        ? t('legalDocuments.documents.notPublished')
                        : t('legalDocuments.versions.versionNumber', {
                            number: doc.currentVersion,
                          })}
                    </TableCell>
                    {canWrite && (
                      <TableCell onClick={stop}>
                        <RestoreIconButton
                          access={canWrite}
                          title={t('legalDocuments.documents.unarchive')}
                          onClick={() => {
                            setUnarchiving(doc);
                          }}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Collapsible>
      )}

      {canWrite && (
        <>
          <LegalDocumentAddDialog
            open={adding}
            onOpenChange={setAdding}
            onCreated={onOpen}
            takenKeys={documents.map((doc) => doc.key)}
          />
          <ConfirmDialog
            open={archiving != null}
            onOpenChange={(open) => {
              if (!open) setArchiving(null);
            }}
            title={t('legalDocuments.documents.archiveTitle')}
            description={t('legalDocuments.documents.archiveDescription', {
              document: archiving == null ? '' : nameOf(archiving),
            })}
            confirmLabel={t('legalDocuments.documents.archive')}
            confirmIcon={<Archive className="h-4 w-4" />}
            isPending={archive.isPending}
            onConfirm={() => {
              if (archiving != null) archive.mutate(archiving.key);
              return false;
            }}
          >
            {archive.isError && <SaveError error={archive.error} />}
          </ConfirmDialog>
          <LegalDocumentUnarchiveDialog
            document={unarchiving}
            documentName={unarchiving == null ? '' : nameOf(unarchiving)}
            onOpenChange={(open) => {
              if (!open) setUnarchiving(null);
            }}
          />
        </>
      )}
    </div>
  );
}
