// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, FileText, Paperclip, Trash2 } from 'lucide-react';
import {
  FileViewerDialog,
  IMAGE_CONTENT_TYPES,
  formatFileSize,
} from '@/components/FileViewerDialog';
import type { ViewerFile } from '@/components/FileViewerDialog';
import { SaveButton } from '@/components/save-button';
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

const STATUS_OPTIONS = ['open', 'in_progress', 'waiting_on_driver', 'resolved', 'closed'] as const;
const PRIORITY_OPTIONS = ['low', 'medium', 'high', 'urgent'] as const;
const CATEGORY_OPTIONS = [
  'billing_dispute',
  'charging_failure',
  'connector_damage',
  'account_issue',
  'payment_problem',
  'reservation_issue',
  'general_inquiry',
] as const;

interface CaseInfoSidebarProps {
  caseDetail: CaseDetail;
}

export function CaseInfoSidebar({ caseDetail }: CaseInfoSidebarProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSupport = useHasPermission('support:write');
  const queryClient = useQueryClient();

  const [editStatus, setEditStatus] = useState('');
  const [editPriority, setEditPriority] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editAssignedTo, setEditAssignedTo] = useState('');
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [deleteAttachment, setDeleteAttachment] = useState<Attachment | null>(null);

  useEffect(() => {
    setEditStatus(caseDetail.status);
    setEditPriority(caseDetail.priority);
    setEditCategory(caseDetail.category);
    setEditAssignedTo(caseDetail.assignedTo ?? '');
  }, [caseDetail]);

  // Every file of the thread, also on messages older than the page loaded.
  const allAttachments = caseDetail.attachments;

  const getDownloadUrl = useCallback(
    async (file: ViewerFile): Promise<string | null> => {
      const att = allAttachments.find((a) => a.id === file.id);
      if (att == null) return null;
      try {
        const res = await api.get<{ downloadUrl: string }>(
          `/v1/support-cases/${caseDetail.id}/messages/${String(att.messageId)}/attachments/${String(att.id)}/download-url`,
        );
        return res.downloadUrl;
      } catch (err) {
        console.warn('Load support case attachment download URL failed', err);
        return null;
      }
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

  function handleSidebarUpdate(): void {
    const patch: Record<string, unknown> = {};
    if (editStatus !== caseDetail.status) patch.status = editStatus;
    if (editPriority !== caseDetail.priority) patch.priority = editPriority;
    if (editCategory !== caseDetail.category) patch.category = editCategory;
    if (editAssignedTo !== (caseDetail.assignedTo ?? '')) {
      patch.assignedTo = editAssignedTo === '' ? null : editAssignedTo;
    }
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
              value={editStatus}
              onChange={(e) => {
                updateMutation.reset();
                setEditStatus(e.target.value);
              }}
            >
              {/* ai_assist is set by the driver AI only: shown, never chosen. */}
              {caseDetail.status === 'ai_assist' && (
                <option value="ai_assist" disabled>
                  {t('supportCases.statuses.ai_assist')}
                </option>
              )}
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {t(`supportCases.statuses.${s}`)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="case-priority-edit" label={t('supportCases.priority')}>
            <Select
              id="case-priority-edit"
              value={editPriority}
              onChange={(e) => {
                updateMutation.reset();
                setEditPriority(e.target.value);
              }}
            >
              {PRIORITY_OPTIONS.map((p) => (
                <option key={p} value={p}>
                  {t(`supportCases.priorities.${p}`)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="case-category-edit" label={t('supportCases.category')}>
            <Select
              id="case-category-edit"
              value={editCategory}
              onChange={(e) => {
                updateMutation.reset();
                setEditCategory(e.target.value);
              }}
            >
              {CATEGORY_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {t(`supportCases.categories.${c}`)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="case-assigned-to-edit" label={t('supportCases.assignedTo')}>
            <UserCombobox
              id="case-assigned-to-edit"
              value={editAssignedTo}
              valueLabel={
                editAssignedTo !== '' && editAssignedTo === caseDetail.assignedTo
                  ? caseDetail.assignedToName
                  : undefined
              }
              onChange={(id) => {
                updateMutation.reset();
                setEditAssignedTo(id);
              }}
            />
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
                  {canWriteSupport && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteAttachment(att);
                      }}
                      className="shrink-0 p-0.5 text-muted-foreground hover:text-destructive"
                      aria-label={t('supportCases.deleteAttachment')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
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
