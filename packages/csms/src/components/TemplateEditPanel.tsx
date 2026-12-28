// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect, forwardRef, useImperativeHandle } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { TemplateEditor } from '@/components/TemplateEditor';
import { api, getApiErrorFieldDetails } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import type { TemplateVariable } from '@/lib/template-variables';
import { LoadingLogo } from '@/components/loading-logo';
import { emailPreviewDocument } from '@/lib/email-preview';

interface NotificationTemplate {
  eventType: string;
  channel: string;
  language: string;
  subject: string | null;
  bodyHtml: string | null;
  isCustomized: boolean;
}

interface PreviewResponse {
  subject: string | null;
  bodyHtml: string | null;
}

interface TemplateEditPanelProps {
  eventType: string;
  channel: 'email' | 'sms' | 'webhook';
  language: string;
  variables: TemplateVariable[];
  onSave?: (() => void | Promise<void>) | undefined;
  /** Reports whether the subject or body differ from the loaded (or last saved) template. */
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  onStatusChange?: (status: { success: string; error: string }) => void;
  /** Reports when a call starts and ends, also when it fails. */
  onPendingChange?: ((pending: TemplatePanelPending) => void) | undefined;
  disabled?: boolean;
}

export interface TemplateEditPanelHandle {
  save: () => void;
  reset: () => void;
  preview: () => void;
}

/** The running calls of the panel, which disable the buttons of the page around it. */
export interface TemplatePanelPending {
  /** A save or a reset runs. */
  write: boolean;
  preview: boolean;
}

/**
 * Why the API refused a template, in the message line: the server's reason per
 * part (a Handlebars mistake with its line), else the translated error.
 */
function templateErrorText(err: unknown, t: TFunction): string {
  const labels: Record<string, string> = {
    subject: t('notifications.subject'),
    bodyHtml: t('notifications.templateBody'),
  };
  const reasons = Object.entries(getApiErrorFieldDetails(err)).map(([part, reason]) => {
    const label = labels[part];
    return label == null ? reason : `${label}: ${reason}`;
  });
  return reasons.length > 0
    ? `${t('notifications.templatePreviewInvalid')} ${reasons.join(' ')}`
    : getErrorMessage(err, t, 'notifications.templateSaveFailed');
}

export const TemplateEditPanel = forwardRef<TemplateEditPanelHandle, TemplateEditPanelProps>(
  function TemplateEditPanel(
    {
      eventType,
      channel,
      language,
      variables,
      onSave,
      onDirtyChange,
      onStatusChange,
      onPendingChange,
      disabled = false,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();

    const [subject, setSubject] = useState('');
    const [bodyText, setBodyText] = useState('');
    const [bodyHtml, setBodyHtml] = useState('');
    const [previewOpen, setPreviewOpen] = useState(false);
    const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

    const templatePath = `/v1/notification-templates?eventType=${encodeURIComponent(eventType)}&channel=${encodeURIComponent(channel)}&language=${encodeURIComponent(language)}`;
    const templateQueryKey = ['notification-template', eventType, channel, language];

    const { data: template, isLoading } = useQuery({
      queryKey: templateQueryKey,
      queryFn: () => api.get<NotificationTemplate>(templatePath),
      enabled: eventType !== '',
    });

    const [loadedKey, setLoadedKey] = useState('');
    // The template as loaded or last saved. Unsaved changes are the differences from it, so
    // loading a template (editor normalization included) never counts as a change.
    const [baseline, setBaseline] = useState({ subject: '', body: '' });
    const currentKey = `${eventType}:${channel}:${language}`;
    if (template != null && currentKey !== loadedKey) {
      setSubject(template.subject ?? '');
      setBodyHtml(template.bodyHtml ?? '');
      setBodyText(channel !== 'email' ? (template.bodyHtml ?? '') : '');
      setBaseline({
        subject: channel === 'email' ? (template.subject ?? '') : '',
        body: template.bodyHtml ?? '',
      });
      setLoadedKey(currentKey);
      onStatusChange?.({ success: '', error: '' });
    }

    const isDirty =
      loadedKey === currentKey &&
      (channel === 'email'
        ? subject !== baseline.subject || bodyHtml !== baseline.body
        : bodyText !== baseline.body);

    useEffect(() => {
      onDirtyChange?.(isDirty);
    }, [isDirty, onDirtyChange]);

    const saveMutation = useMutation({
      mutationFn: async () => {
        // Validate and save settings (recipient/webhook URL) first
        if (onSave != null) {
          await onSave();
        }
        const sent = {
          subject: channel === 'email' ? subject : '',
          body: channel === 'email' ? bodyHtml : bodyText,
        };
        // The API keeps the subject or body this user did not change as it is
        // stored now, and answers with the template it stored.
        const stored = await api.put<NotificationTemplate>('/v1/notification-templates', {
          eventType,
          channel,
          language,
          subject: channel === 'email' ? sent.subject : null,
          bodyHtml: sent.body,
          base: {
            subject: channel === 'email' ? baseline.subject : null,
            bodyHtml: baseline.body,
          },
        });
        const saved = {
          subject: channel === 'email' ? (stored.subject ?? '') : '',
          body: stored.bodyHtml ?? '',
        };
        return { sent, saved };
      },
      onMutate: () => {
        // The message of the last try goes when a new one starts.
        onStatusChange?.({ success: '', error: '' });
      },
      onSuccess: ({ sent, saved }) => {
        setBaseline(saved);
        // What another user saved shows, unless this user typed on meanwhile.
        const show = (sent: string, stored: string) => (current: string) =>
          current === sent ? stored : current;
        if (channel === 'email') {
          setSubject(show(sent.subject, saved.subject));
          setBodyHtml(show(sent.body, saved.body));
        } else {
          setBodyText(show(sent.body, saved.body));
        }
        // A page with settings of its own around the template says itself what was saved.
        if (onSave == null) {
          onStatusChange?.({ success: t('notifications.templateSaved'), error: '' });
        }
        void queryClient.invalidateQueries({ queryKey: templateQueryKey });
        void queryClient.invalidateQueries({
          queryKey: ['audit', 'notification_template'],
        });
      },
      onError: (err: unknown) => {
        onStatusChange?.({ success: '', error: templateErrorText(err, t) });
      },
    });

    const resetMutation = useMutation({
      mutationFn: () =>
        api.delete(
          `/v1/notification-templates?eventType=${encodeURIComponent(eventType)}&channel=${encodeURIComponent(channel)}&language=${encodeURIComponent(language)}`,
        ),
      onSuccess: async () => {
        await queryClient.refetchQueries({ queryKey: templateQueryKey });
        void queryClient.invalidateQueries({
          queryKey: ['audit', 'notification_template'],
        });
        setLoadedKey('');
        onStatusChange?.({ success: t('notifications.templateReset'), error: '' });
      },
      onError: (err: unknown) => {
        onStatusChange?.({ success: '', error: templateErrorText(err, t) });
      },
    });

    const previewMutation = useMutation({
      mutationFn: () =>
        api.post<PreviewResponse>('/v1/notification-templates/preview', {
          eventType,
          channel,
          language,
          subject: channel === 'email' ? subject : null,
          bodyHtml: channel === 'email' ? bodyHtml : bodyText,
        }),
      onMutate: () => {
        onStatusChange?.({ success: '', error: '' });
      },
      onSuccess: () => {
        setPreviewOpen(true);
      },
      onError: (err: unknown) => {
        onStatusChange?.({ success: '', error: templateErrorText(err, t) });
      },
    });

    // Reported as state: a page that read these from the ref kept the value of its last
    // render, so a refused save left Save and Reset disabled for good.
    const write = saveMutation.isPending || resetMutation.isPending;
    const preview = previewMutation.isPending;
    useEffect(() => {
      onPendingChange?.({ write, preview });
    }, [write, preview, onPendingChange]);

    useImperativeHandle(
      ref,
      () => ({
        save() {
          saveMutation.mutate();
        },
        reset() {
          setResetConfirmOpen(true);
        },
        preview() {
          previewMutation.mutate();
        },
      }),
      [saveMutation, previewMutation],
    );

    if (isLoading) {
      return (
        <Card>
          <CardContent className="p-6 text-center text-muted-foreground">
            <LoadingLogo size="inline" />
          </CardContent>
        </Card>
      );
    }

    return (
      <div className="space-y-4">
        <Card className={disabled ? 'opacity-50 pointer-events-none' : ''}>
          <CardContent className="p-6">
            <TemplateEditor
              channel={channel}
              subject={subject}
              onSubjectChange={setSubject}
              bodyText={bodyText}
              onBodyTextChange={setBodyText}
              bodyHtml={bodyHtml}
              onBodyHtmlChange={setBodyHtml}
              variables={variables}
            />
          </CardContent>
        </Card>

        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent className="max-w-[95vw] md:max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t('notifications.preview')}</DialogTitle>
            </DialogHeader>
            {previewMutation.isSuccess && (
              <div className="space-y-4">
                {previewMutation.data.subject != null && (
                  <div>
                    <Label className="text-xs text-muted-foreground">
                      {t('notifications.subject')}
                    </Label>
                    <p className="text-sm mt-1">{previewMutation.data.subject}</p>
                  </div>
                )}
                {previewMutation.data.bodyHtml != null && (
                  <div>
                    <Label className="text-xs text-muted-foreground">
                      {t('notifications.templateBody')}
                    </Label>
                    {channel === 'email' ? (
                      <iframe
                        title={t('notifications.htmlPreview')}
                        srcDoc={emailPreviewDocument(previewMutation.data.bodyHtml)}
                        className="w-full min-h-[250px] md:min-h-[400px] bg-white border rounded-md mt-1"
                        sandbox=""
                      />
                    ) : (
                      <pre className="text-sm whitespace-pre-wrap bg-muted p-3 rounded-md mt-1">
                        {previewMutation.data.bodyHtml}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={resetConfirmOpen}
          onOpenChange={setResetConfirmOpen}
          title={t('notifications.resetToDefault')}
          description={t('notifications.resetConfirmMessage')}
          confirmLabel={t('notifications.resetToDefault')}
          onConfirm={() => {
            resetMutation.mutate();
          }}
        />
      </div>
    );
  },
);
