// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  SUPPORT_CASE_CATEGORIES,
  SUPPORT_CASE_PRIORITIES,
  SUPPORT_CASE_STATUSES,
} from '@evtivity/lib/support-case-options';
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, FileText, Paperclip } from 'lucide-react';
import {
  FileViewerDialog,
  IMAGE_CONTENT_TYPES,
  formatFileSize,
} from '@/components/FileViewerDialog';
import type { ViewerFile } from '@/components/FileViewerDialog';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { useCanReadSource } from '@/navigation/route-access';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { UserCombobox } from '@/components/user-combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SavedMessage } from '@/components/saved-message';
import { api, getApiErrorCode } from '@/lib/api';
import { EmptyState } from '@/components/ui/content-state';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasPermission } from '@/lib/auth';

interface Attachment {
  id: number;
  messageId: number;
  fileName: string;
  fileSize: number;
  contentType: string;
  createdAt: string;
}

interface Message {
  id: number;
  senderType: 'driver' | 'operator' | 'system' | 'assistant';
  senderId: string | null;
  body: string;
  isInternal: boolean;
  createdAt: string;
  attachments: Attachment[];
}

interface CaseDetail {
  id: string;
  status: string;
  priority: string;
  category: string;
  assignedTo: string | null;
  assignedToName: string | null;
  messages: Message[];
  /** Every attachment of the thread, oldest first. */
  attachments: Attachment[];
}

interface CaseInfoSidebarProps {
  caseDetail: CaseDetail;
}

/** The fields an agent changes beside the thread; an empty assignee is nobody. */
interface CaseFields {
  status: string;
  priority: string;
  category: string;
  assignedTo: string;
}

function withoutStored(picks: Partial<CaseFields>, stored: CaseFields): Partial<CaseFields> {
  return Object.fromEntries(
    Object.entries(picks).filter(([key, value]) => stored[key as keyof CaseFields] !== value),
  );
}

export function CaseInfoSidebar({ caseDetail }: CaseInfoSidebarProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSupport = useHasPermission('support:write');
  const canReadUsers = useCanReadSource('/users');
  const queryClient = useQueryClient();

  // Only the picks not saved yet: a new message or a change of another agent
  // reads the case again, which must neither drop a pick nor, on Save, put
  // back a field this agent did not touch.
  const stored: CaseFields = {
    status: caseDetail.status,
    priority: caseDetail.priority,
    category: caseDetail.category,
    assignedTo: caseDetail.assignedTo ?? '',
  };
  const [picks, setPicks] = useState<Partial<CaseFields>>({});
  // The status the agent saw when choosing another one. A reload must not replace it: the save
  // names it, so a case the driver closed or reopened meanwhile is not changed back unseen.
  const [seenStatus, setSeenStatus] = useState(caseDetail.status);
  const values: CaseFields = { ...stored, ...picks };
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [deleteAttachment, setDeleteAttachment] = useState<Attachment | null>(null);

  // A pick the case now holds is saved: from here the field follows the case.
  const storedKey = JSON.stringify(stored);
  useEffect(() => {
    const now = JSON.parse(storedKey) as CaseFields;
    setPicks((current) => withoutStored(current, now));
  }, [storedKey]);

  // Every file of the thread, also on messages older than the page loaded.
  const allAttachments = caseDetail.attachments;

  const getDownloadUrl = useCallback(
    async (file: ViewerFile): Promise<string> => {
      const messageId = allAttachments.find((a) => a.id === file.id)?.messageId;
      const res = await api.get<{ downloadUrl: string }>(
        `/v1/support-cases/${caseDetail.id}/messages/${String(messageId)}/attachments/${String(file.id)}/download-url`,
      );
      return res.downloadUrl;
    },
    [allAttachments, caseDetail.id],
  );

  const updateMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.patch(`/v1/support-cases/${caseDetail.id}`, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['support-cases', caseDetail.id] });
      void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
    },
    onError: (err) => {
      // The driver closed or reopened the case meanwhile: load its current status.
      if (getApiErrorCode(err) === 'SUPPORT_CASE_CHANGED') {
        setPicks((current) => {
          const rest = { ...current };
          delete rest.status;
          return rest;
        });
        void queryClient.invalidateQueries({ queryKey: ['support-cases', caseDetail.id] });
      }
    },
  });

  const deleteAttachmentMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (att: Attachment) =>
      api.delete(
        `/v1/support-cases/${caseDetail.id}/messages/${String(att.messageId)}/attachments/${String(att.id)}`,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['support-cases', caseDetail.id] });
      setDeleteAttachment(null);
    },
  });

  function pick(field: keyof CaseFields, value: string): void {
    updateMutation.reset();
    if (field === 'status' && picks.status == null) setSeenStatus(stored.status);
    setPicks((current) => ({ ...current, [field]: value }));
  }

  function handleSidebarUpdate(): void {
    const patch: Record<string, unknown> = withoutStored(picks, stored);
    if (patch.status != null) patch.expectedStatus = seenStatus;
    if (patch.assignedTo === '') patch.assignedTo = null;
    if (Object.keys(patch).length > 0) {
      updateMutation.mutate(patch);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4 pt-6">
          <FormField id="case-status-select" label={t('common.status')}>
            <Select
              id="case-status-select"
              value={values.status}
              disabled={!canWriteSupport}
              onChange={(e) => {
                pick('status', e.target.value);
              }}
            >
              {/* ai_assist is set by the driver AI only: shown, never chosen. */}
              {caseDetail.status === 'ai_assist' && (
                <option value="ai_assist" disabled>
                  {t('supportCases.statuses.ai_assist')}
                </option>
              )}
              {SUPPORT_CASE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`supportCases.statuses.${s}`)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="case-priority-edit" label={t('supportCases.priority')}>
            <Select
              id="case-priority-edit"
              value={values.priority}
              disabled={!canWriteSupport}
              onChange={(e) => {
                pick('priority', e.target.value);
              }}
            >
              {SUPPORT_CASE_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {t(`supportCases.priorities.${p}`)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="case-category-edit" label={t('supportCases.category')}>
            <Select
              id="case-category-edit"
              value={values.category}
              disabled={!canWriteSupport}
              onChange={(e) => {
                pick('category', e.target.value);
              }}
            >
              {SUPPORT_CASE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`supportCases.categories.${c}`)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="case-assigned-to-edit" label={t('supportCases.assignedTo')}>
            {canReadUsers ? (
              <UserCombobox
                id="case-assigned-to-edit"
                value={values.assignedTo}
                valueLabel={
                  values.assignedTo !== '' && values.assignedTo === caseDetail.assignedTo
                    ? caseDetail.assignedToName
                    : undefined
                }
                disabled={!canWriteSupport}
                onChange={(id) => {
                  pick('assignedTo', id);
                }}
              />
            ) : (
              // Without the right to read users there is nobody to pick from: the name only.
              <Input id="case-assigned-to-edit" value={caseDetail.assignedToName ?? '-'} disabled />
            )}
          </FormField>

          <div className="flex flex-wrap items-center justify-end gap-3">
            {updateMutation.isSuccess && <SavedMessage />}
            <SaveButton
              access="support:write"
              isPending={updateMutation.isPending}
              type="button"
              onClick={handleSidebarUpdate}
            />
          </div>

          {updateMutation.isError && <SaveError error={updateMutation.error} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Paperclip className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-base">{t('supportCases.attachments')}</CardTitle>
            </div>
            {allAttachments.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {t('supportCases.attachmentCount', { count: allAttachments.length })}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {allAttachments.length === 0 ? (
            <EmptyState>{t('supportCases.noAttachments')}</EmptyState>
          ) : (
            <div className="space-y-1">
              {allAttachments.map((att, idx) => (
                <div
                  key={att.id}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setViewerIndex(idx);
                    }}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left"
                  >
                    {IMAGE_CONTENT_TYPES.has(att.contentType) ? (
                      <Eye className="h-4 w-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate flex-1">{att.fileName}</span>
                  </button>
                  <RemoveIconButton
                    access="support:write"
                    size="xs"
                    title={t('supportCases.deleteAttachment')}
                    subject={att.fileName}
                    onClick={() => {
                      setDeleteAttachment(att);
                    }}
                  />
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatFileSize(att.fileSize)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteAttachment != null}
        onOpenChange={(open) => {
          if (!open) setDeleteAttachment(null);
        }}
        title={t('supportCases.deleteAttachment')}
        description={t('supportCases.confirmDeleteAttachment')}
        confirmLabel={t('common.delete')}
        variant="destructive"
        onConfirm={() => {
          if (deleteAttachment != null) {
            deleteAttachmentMutation.mutate(deleteAttachment);
          }
          return true;
        }}
      />

      {viewerIndex != null && (
        <FileViewerDialog
          files={allAttachments}
          currentIndex={viewerIndex}
          onClose={() => {
            setViewerIndex(null);
          }}
          onNavigate={setViewerIndex}
          getDownloadUrl={getDownloadUrl}
        />
      )}
    </div>
  );
}
