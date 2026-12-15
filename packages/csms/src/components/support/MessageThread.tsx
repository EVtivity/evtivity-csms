// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Textarea } from '@/components/ui/textarea';
import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Download, Sparkles, Square } from 'lucide-react';
import { FileUploadButton } from '@/components/ui/file-upload-button';
import { useStorageGuard } from '@/components/StorageUnavailableDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api, getApiErrorCode } from '@/lib/api';
import { ToolSteps } from '@/components/ai/ToolSteps';
import { aiErrorText } from '@/components/ai/ai-error-text';
import { useAiStream } from '@/components/ai/use-ai-stream';
import { useAiStatus } from '@/components/ai/use-ai-status';
import type { AiToolStepView } from '@/components/ai/ai-turn';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime } from '@/lib/timezone';
import { formatNumber } from '@/lib/formatting';
import { ButtonSpinner } from '@/components/ui/button-spinner';
import { sendStorageUpload, type StorageUploadTicket } from '@evtivity/lib/storage-upload';
import { Pagination } from '@/components/ui/pagination';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { EmptyState } from '@/components/ui/content-state';
import { Progress } from '@/components/ui/progress';
import { RemovableChip } from '@/components/ui/removable-chip';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { useHasPermission } from '@/lib/auth';

/** Messages per page of the thread; page 1 holds the newest. */
export const CASE_MESSAGE_PAGE_SIZE = 20;

// The attachment allowlist of the API upload pipeline (images, PDF, text).
const ATTACHMENT_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,application/pdf,text/csv,text/plain,application/json,.log,.jsonl,.ndjson';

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

interface MessageThreadProps {
  caseId: string;
  /** One page of the thread, oldest first; page 1 holds the newest messages. */
  messages: Message[];
  messagePage: number;
  messageTotalPages: number;
  onMessagePageChange: (page: number) => void;
  timezone: string;
  /** Whether attachment storage is set up; undefined until known. */
  s3Configured?: boolean | undefined;
  supportAiEnabled: boolean;
  onMessageSent: () => void;
}

export function MessageThread({
  caseId,
  messages,
  messagePage,
  messageTotalPages,
  onMessagePageChange,
  timezone,
  s3Configured,
  supportAiEnabled,
  onMessageSent,
}: MessageThreadProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSupport = useHasPermission('support:write');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Set by a tool step: text the model wrote before a tool call is its own narration
  // ("I'll start by reading the case"), so the text after the step replaces it.
  const aiNewDraft = useRef(false);

  const [messageBody, setMessageBody] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const storage = useStorageGuard(s3Configured);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [confirmAiOverwrite, setConfirmAiOverwrite] = useState(false);
  const aiStream = useAiStream();
  // The setting alone is not enough: the status also needs a provider with a key.
  const aiStatus = useAiStatus();
  const showAiAssist = supportAiEnabled && aiStatus.support;
  const [aiSteps, setAiSteps] = useState<AiToolStepView[]>([]);
  const [aiErrorCode, setAiErrorCode] = useState<string | null>(null);

  async function handleSendMessage(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (messageBody.trim() === '') return;
    setIsSending(true);
    setSendError(null);

    try {
      const message = await api.post<{ id: number }>(`/v1/support-cases/${caseId}/messages`, {
        body: messageBody,
        isInternal,
      });

      for (let fileIdx = 0; fileIdx < pendingFiles.length; fileIdx++) {
        const file = pendingFiles[fileIdx];
        if (file == null) continue;
        setUploadProgress({ current: fileIdx + 1, total: pendingFiles.length });

        // The server picks the type (the browser gives none for .log and
        // .jsonl) and storage enforces the size and type of the presigned upload.
        const ticket = await api.post<StorageUploadTicket & { s3Key: string }>(
          `/v1/support-cases/${caseId}/messages/${String(message.id)}/attachments/upload-url`,
          {
            fileName: file.name,
            contentType: file.type,
            fileSize: file.size,
          },
        );

        const { s3Key } = ticket;
        const uploadRes = await sendStorageUpload(ticket, file);
        if (!uploadRes.ok) {
          throw new Error(t('supportCases.attachmentUploadFailed'));
        }

        await api.post(`/v1/support-cases/${caseId}/messages/${String(message.id)}/attachments`, {
          s3Key,
        });
      }

      onMessageSent();
      setMessageBody('');
      setIsInternal(false);
      setPendingFiles([]);
    } catch (err) {
      if (storage.handleUploadError(err)) {
        // The message was sent without its files: the dialog explains why.
        onMessageSent();
        setMessageBody('');
        setIsInternal(false);
      } else {
        setSendError(getErrorMessage(err, t, 'supportCases.sendFailed'));
      }
    } finally {
      setIsSending(false);
      setUploadProgress(null);
    }
  }

  function removePendingFile(index: number): void {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
  }

  // The draft streams into the message box; the operator reviews it before sending.
  async function handleAiAssist(): Promise<void> {
    setSendError(null);
    setAiErrorCode(null);
    setAiSteps([]);
    aiNewDraft.current = false;
    setMessageBody('');
    const outcome = await aiStream.run(
      `/v1/support-cases/${encodeURIComponent(caseId)}/ai-assist`,
      { isInternalNote: isInternal },
      (event) => {
        if (event.type === 'text_delta') {
          const newDraft = aiNewDraft.current;
          aiNewDraft.current = false;
          setMessageBody((prev) => (newDraft ? event.text : prev + event.text));
        } else if (event.type === 'tool_step') {
          aiNewDraft.current = true;
          setAiSteps((prev) => {
            const step: AiToolStepView = {
              toolCallId: event.toolCallId,
              name: event.name,
              status: event.status,
              ...(event.summary !== undefined ? { summary: event.summary } : {}),
              ...(event.reason !== undefined ? { reason: event.reason } : {}),
              ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
            };
            const index = prev.findIndex((s) => s.toolCallId === event.toolCallId);
            return index === -1 ? [...prev, step] : prev.map((s, i) => (i === index ? step : s));
          });
        } else if (event.type === 'error') {
          setAiErrorCode(event.code);
        }
      },
    );
    if (outcome.kind === 'failed') {
      setAiErrorCode(getApiErrorCode(outcome.error) ?? 'AI_ERROR');
    }
  }

  function onAiAssistClick(): void {
    if (messageBody.trim() !== '') {
      setConfirmAiOverwrite(true);
      return;
    }
    void handleAiAssist();
  }

  async function handleDownload(attachment: Attachment): Promise<void> {
    const { downloadUrl } = await api.get<{ downloadUrl: string }>(
      `/v1/support-cases/${caseId}/messages/${String(attachment.messageId)}/attachments/${String(attachment.id)}/download-url`,
    );
    window.open(downloadUrl, '_blank', 'noopener,noreferrer');
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('supportCases.messages')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {messages.length === 0 && <EmptyState>{t('supportCases.noMessages')}</EmptyState>}
        {messages.map((msg) => (
          <MessageBubble
            key={msg.id}
            message={msg}
            timezone={timezone}
            onDownload={(att) => {
              void handleDownload(att);
            }}
          />
        ))}
        <div ref={messagesEndRef} />
        <Pagination
          page={messagePage}
          totalPages={messageTotalPages}
          onPageChange={onMessagePageChange}
        />

        {canWriteSupport && (
          <form
            onSubmit={(e) => {
              void handleSendMessage(e);
            }}
            className="space-y-3 border-t pt-4"
          >
            <Textarea
              value={messageBody}
              onChange={(e) => {
                setMessageBody(e.target.value);
              }}
              readOnly={aiStream.streaming}
              aria-busy={aiStream.streaming}
              aria-label={t('supportCases.messagePlaceholder')}
              placeholder={t('supportCases.messagePlaceholder')}
              rows={3}
            />
            {pendingFiles.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pendingFiles.map((file, i) => (
                  <RemovableChip
                    key={i}
                    removeLabel={t('ai.removeAttachment', { name: file.name })}
                    onRemove={() => {
                      removePendingFile(i);
                    }}
                  >
                    {file.name}
                  </RemovableChip>
                ))}
              </div>
            )}
            {uploadProgress != null && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {t('supportCases.uploadingFileProgress', {
                    current: uploadProgress.current,
                    total: uploadProgress.total,
                  })}
                </p>
                <Progress
                  size="xs"
                  pulse
                  value={(uploadProgress.current / uploadProgress.total) * 100}
                  aria-label={t('supportCases.uploadingFileProgress', {
                    current: uploadProgress.current,
                    total: uploadProgress.total,
                  })}
                />
              </div>
            )}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 md:gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <CheckboxField
                  id="support-internal-note"
                  label={t('supportCases.internalNote')}
                  labelClassName="font-normal leading-5"
                  checked={isInternal}
                  onChange={(e) => {
                    setIsInternal(e.target.checked);
                  }}
                />
                <FileUploadButton
                  variant="outline"
                  size="sm"
                  multiple
                  accept={ATTACHMENT_ACCEPT}
                  guard={storage.guard}
                  data-testid="support-attach"
                  onFiles={(files) => {
                    setPendingFiles((prev) => [...prev, ...files]);
                  }}
                >
                  {t('supportCases.uploadAttachment')}
                </FileUploadButton>
                {showAiAssist &&
                  (aiStream.streaming ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={aiStream.stop}
                      data-testid="support-ai-stop"
                    >
                      <ButtonSpinner />
                      <Square className="ml-1 h-3 w-3" />
                      <span className="ml-1">{t('supportCases.aiAssistStop')}</span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSending}
                      onClick={onAiAssistClick}
                      title={t('supportCases.aiAssistTooltip')}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span className="ml-1">{t('supportCases.aiAssist')}</span>
                    </Button>
                  ))}
              </div>
              <Button
                type="submit"
                size="sm"
                className="relative"
                disabled={isSending || aiStream.streaming || messageBody.trim() === ''}
              >
                <ButtonPendingLabel pending={isSending}>
                  {t('supportCases.sendMessage')}
                </ButtonPendingLabel>
              </Button>
            </div>
            {aiSteps.length > 0 && <ToolSteps steps={aiSteps} label="ai.sources" />}
            {aiErrorCode != null && <SaveError>{aiErrorText(aiErrorCode, t)}</SaveError>}
            {sendError != null && <FieldError>{sendError}</FieldError>}
          </form>
        )}
        <ConfirmDialog
          open={confirmAiOverwrite}
          onOpenChange={setConfirmAiOverwrite}
          title={t('supportCases.aiAssistOverwriteTitle')}
          description={t('supportCases.aiAssistOverwriteDescription')}
          confirmLabel={t('supportCases.aiAssistOverwriteConfirm')}
          variant="default"
          onConfirm={() => {
            void handleAiAssist();
          }}
        />
        {storage.dialog}
      </CardContent>
    </Card>
  );
}

function MessageBubble({
  message,
  timezone,
  onDownload,
}: {
  message: Message;
  timezone: string;
  onDownload: (attachment: Attachment) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const isSystem = message.senderType === 'system';
  const isAssistant = message.senderType === 'assistant';
  const isInternal = message.isInternal;

  if (isSystem) {
    return (
      <div className="text-center text-xs text-muted-foreground py-2 italic">
        {message.body}
        <span className="ml-2">{formatDateTime(message.createdAt, timezone)}</span>
      </div>
    );
  }

  return (
    <div
      className={`rounded-lg p-3 text-sm ${
        isInternal
          ? 'border border-warning/40 bg-warning/10'
          : isAssistant
            ? 'border border-dashed border-info/50 bg-info/5'
            : message.senderType === 'driver'
              ? 'bg-muted'
              : 'bg-primary/5'
      }`}
      data-sender={message.senderType}
    >
      <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
        <span className="font-medium">
          {isAssistant ? (
            <span className="inline-flex items-center gap-1">
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
              {t('supportCases.ai.automaticAnswer')}
            </span>
          ) : message.senderType === 'driver' ? (
            t('supportCases.driverMessage')
          ) : (
            t('supportCases.operatorMessage')
          )}
          {isInternal && (
            <span className="ml-2 text-warning-text">({t('supportCases.internalNote')})</span>
          )}
        </span>
        <span>{formatDateTime(message.createdAt, timezone)}</span>
      </div>
      <p className="whitespace-pre-wrap">{message.body}</p>
      {message.attachments.length > 0 && (
        <div className="mt-2 space-y-1">
          {message.attachments.map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => {
                onDownload(att);
              }}
              className="flex items-center gap-1 text-xs text-link hover:underline"
            >
              <Download className="h-3 w-3" />
              {att.fileName}
              <span className="text-muted-foreground">
                ({formatNumber(att.fileSize / 1024, 0)} KB)
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
