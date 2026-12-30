// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { supportSystemMessageLabel } from '@/lib/support-system-message';
import { Textarea } from '@/components/ui/textarea';
import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Download, Sparkles, Square } from 'lucide-react';
import { FileUploadButton } from '@/components/ui/file-upload-button';
import { useStorageGuard } from '@/components/StorageUnavailableDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { ToolSteps } from '@/components/ai/ToolSteps';
import { aiErrorText } from '@/components/ai/ai-error-text';
import { useAiStream } from '@/components/ai/use-ai-stream';
import { useAiStatus } from '@/components/ai/use-ai-status';
import type { AiToolStepView } from '@/components/ai/ai-turn';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime } from '@/lib/timezone';
import { formatFileSize } from '@/lib/formatting';
import { ButtonSpinner } from '@/components/ui/button-spinner';
import { sendStorageUpload, type StorageUploadTicket } from '@evtivity/lib/storage-upload';
import { SUPPORT_TEXT_FILE_KEPT_BYTES } from '@evtivity/lib/support-case-options';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { InfoNote } from '@/components/ui/info-note';
import { useToast } from '@/components/ui/toast';
import { Pagination } from '@/components/ui/pagination';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { EmptyState } from '@/components/ui/content-state';
import { Progress } from '@/components/ui/progress';
import { RemovableChip } from '@/components/ui/removable-chip';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { useHasPermission } from '@/lib/auth';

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

const ATTACHMENT_NAME = /\.(jpe?g|png|webp|gif|pdf|csv|txt|json|log|jsonl|ndjson)$/i;

const TEXT_NAME = /\.(csv|txt|json|log|jsonl|ndjson)$/i;

/** A first look by type or name; the API checks the content before anything is sent. */
function isAttachable(file: File): boolean {
  return (
    ATTACHMENT_NAME.test(file.name) ||
    (file.type !== '' && ATTACHMENT_ACCEPT.split(',').includes(file.type))
  );
}

/** The API stores only the first part of a longer text file (`sanitizeText`). */
function isShortened(file: File): boolean {
  return TEXT_NAME.test(file.name) && file.size > SUPPORT_TEXT_FILE_KEPT_BYTES;
}

/** The file the API refused with the message (`details.fileName`). */
function refusedFileName(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const { details } = (err.body ?? {}) as { details?: { fileName?: unknown } };
  return typeof details?.fileName === 'string' ? details.fileName : null;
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
  const { toast } = useToast();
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
    name: string;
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

  // One id per text and files: a repeated Send of the same message finds the first one.
  const lastSend = useRef({ content: '', id: '' });
  function sendIdFor(body: string, internal: boolean, files: File[]): string {
    const content = JSON.stringify([
      body,
      internal,
      files.map((file) => [file.name, file.size, file.lastModified]),
    ]);
    if (lastSend.current.content !== content) {
      lastSend.current = { content, id: randomUuidV4() };
    }
    return lastSend.current.id;
  }

  function addFiles(files: File[]): void {
    const allowed = files.filter(isAttachable);
    const refused = files.find((file) => !isAttachable(file));
    setSendError(
      refused != null
        ? t('supportCases.fileNotAdded', {
            fileName: refused.name,
            reason: t('errors.AI_ATTACHMENT_TYPE_NOT_ALLOWED'),
          })
        : null,
    );
    setPendingFiles((prev) => [...prev, ...allowed]);
  }

  function changeInternal(internal: boolean): void {
    setIsInternal(internal);
    // Files chosen for a note of the operators never go out with a reply to the driver.
    if (!internal && pendingFiles.length > 0) {
      setPendingFiles([]);
      setSendError(t('supportCases.noteFilesRemoved'));
    }
  }

  async function handleSendMessage(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (messageBody.trim() === '') return;
    setIsSending(true);
    setSendError(null);

    let refusedFile: string | null = null;
    try {
      const sendId = sendIdFor(messageBody, isInternal, pendingFiles);
      // Every file goes up before the message exists: a refused one sends nothing.
      const attachments: string[] = [];
      for (const [index, file] of pendingFiles.entries()) {
        setUploadProgress({
          name: file.name,
          current: index + 1,
          total: pendingFiles.length,
        });
        refusedFile = file.name;
        // The server picks the type (the browser gives none for .log and
        // .jsonl) and storage enforces the size and type of the presigned upload.
        const ticket = await api.post<StorageUploadTicket & { s3Key: string }>(
          `/v1/support-cases/${caseId}/attachments/upload-url`,
          { sendId, fileName: file.name, contentType: file.type, fileSize: file.size },
        );
        const uploadRes = await sendStorageUpload(ticket, file);
        if (!uploadRes.ok) throw new Error(t('supportCases.attachmentUploadFailed'));
        attachments.push(ticket.s3Key);
      }
      refusedFile = null;

      await api.post(`/v1/support-cases/${caseId}/messages`, {
        body: messageBody,
        isInternal,
        sendId,
        ...(attachments.length > 0 ? { attachments } : {}),
      });

      lastSend.current = { content: '', id: '' };
      onMessageSent();
      setMessageBody('');
      setIsInternal(false);
      setPendingFiles([]);
    } catch (err) {
      if (!storage.handleUploadError(err)) {
        const reason = getErrorMessage(err, t, 'supportCases.sendFailed');
        const fileName = refusedFile ?? refusedFileName(err);
        setSendError(
          fileName != null ? t('supportCases.fileRefused', { fileName, reason }) : reason,
        );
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
    try {
      const { downloadUrl } = await api.get<{ downloadUrl: string }>(
        `/v1/support-cases/${caseId}/messages/${String(attachment.messageId)}/attachments/${String(attachment.id)}/download-url`,
      );
      window.open(downloadUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'supportCases.downloadFailed'),
      });
    }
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
            noValidate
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
              {...(isInternal ? {} : { 'aria-describedby': 'support-message-reader' })}
            />
            {!isInternal && (
              <p id="support-message-reader" className="text-xs text-muted-foreground">
                {t('supportCases.driverSeesText')}
              </p>
            )}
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
            {pendingFiles.filter(isShortened).map((file, i) => (
              <InfoNote key={i} tone="warning">
                {t('supportCases.textShortened', { fileName: file.name })}
              </InfoNote>
            ))}
            {uploadProgress != null && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {t('supportCases.uploadingFileProgress', {
                    name: uploadProgress.name,
                    current: uploadProgress.current,
                    total: uploadProgress.total,
                  })}
                </p>
                <Progress
                  size="xs"
                  pulse
                  value={(uploadProgress.current / uploadProgress.total) * 100}
                  aria-label={t('supportCases.uploadingFileProgress', {
                    name: uploadProgress.name,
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
                    changeInternal(e.target.checked);
                  }}
                />
                <FileUploadButton
                  variant="outline"
                  size="sm"
                  multiple
                  accept={ATTACHMENT_ACCEPT}
                  guard={storage.guard}
                  data-testid="support-attach"
                  onFiles={addFiles}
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
        {supportSystemMessageLabel(t, message.body)}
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
              <span className="text-muted-foreground">({formatFileSize(att.fileSize)})</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
