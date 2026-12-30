// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PlainName } from '@/components/ui/plain-name';
import { eventName } from '@/lib/plain-names';
import { useState, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FieldLock } from '@/components/ui/field-lock';
import { FormField } from '@/components/ui/form-field';
import { Toggle } from '@/components/ui/toggle';
import { LanguageSelect } from '@/components/ui/language-select';
import {
  TemplateEditPanel,
  type TemplateChange,
  type TemplateEditPanelHandle,
  type TemplatePanelPending,
} from '@/components/TemplateEditPanel';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { isSecurityTemplateEventType } from '@evtivity/lib/notification-events';
import { getErrorMessage } from '@/lib/error-message';
import { TEMPLATE_VARIABLES, COMMON_VARIABLES } from '@/lib/template-variables';
import { StatusDot } from '@/components/ui/status-dot';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { SideList } from '@/components/ui/side-list';
import { StatusMessage } from '@/components/saved-message';
import { useUnsavedChanges } from '@/lib/unsaved-changes';

const CHANNEL_LABELS: Record<string, string> = {
  email: 'Email',
  sms: 'SMS',
  webhook: 'Webhook',
};

export interface EventSection {
  title: string;
  events: readonly string[];
}

/** One on/off switch per event type (all channels), saved as soon as it changes. */
export interface EventSwitch {
  /** Stored state per event type. No entry means on. */
  enabledMap: Map<string, boolean>;
  /** Event types that are always on: shown on and locked, with a tooltip. */
  isRequired: (eventType: string) => boolean;
  requiredTooltip: string;
  switchTooltip: string;
  canEdit: boolean;
  onChange: (eventType: string, enabled: boolean) => Promise<void>;
}

interface EventSettingsLayoutProps {
  sidebarTitle: string;
  emptyMessage: string;
  sections: EventSection[];
  channels: readonly string[];
  /** The channels one event type is sent on, when fewer than `channels`. */
  channelsFor?: (eventType: string) => readonly string[];
  channelTooltip?: string;
  toggleEndpoint?: string;
  toggleQueryKey?: string[];
  enabledMap?: Map<string, boolean>;
  defaultEnabled?: boolean;
  eventSwitch?: EventSwitch;
  /** Shown for the selected event below its settings, whatever the channel (driver choice). */
  renderEventExtra?: (selectedEvent: string) => React.ReactNode;
  renderSettingsExtra?: (props: {
    selectedEvent: string;
    channel: string;
    language: string;
  }) => React.ReactNode;
  /** Whether the settings extra differs from its stored value for this event and channel. */
  isSettingsExtraDirty?: (props: { selectedEvent: string; channel: string }) => boolean;
  onSave?: (props: {
    eventType: string;
    channel: string;
    language: string;
    /** The changed text of the template, saved in the same request; null when unchanged. */
    template: TemplateChange | null;
  }) => ReturnType<NonNullable<React.ComponentProps<typeof TemplateEditPanel>['onSave']>>;
}

export function EventSettingsLayout({
  sidebarTitle,
  emptyMessage,
  sections,
  channels,
  channelsFor,
  channelTooltip,
  toggleEndpoint,
  toggleQueryKey,
  enabledMap,
  defaultEnabled,
  eventSwitch,
  renderEventExtra,
  renderSettingsExtra,
  isSettingsExtraDirty,
  onSave,
}: EventSettingsLayoutProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Template and event setting writes are company-wide: the API answers 404 to a
  // site-restricted user. Templates stay readable.
  const canWrite = useHasCompanyWidePermission('notifications:write');
  // Security templates (password reset, invitations, codes, security notices) also
  // need settings.system:write, as the API requires.
  const canWriteSecurityTemplates = useHasCompanyWidePermission('settings.system:write');

  const [selectedEvent, setSelectedEvent] = useState('');
  const [channelChoice, setChannel] = useState<string>(channels[0] ?? 'email');
  const eventChannels =
    selectedEvent !== '' ? (channelsFor?.(selectedEvent) ?? channels) : channels;
  // An event sent on fewer channels (driver.AccountVerification is email only) falls back to
  // its first channel instead of showing a template that is never sent.
  const channel = eventChannels.includes(channelChoice)
    ? channelChoice
    : (eventChannels[0] ?? channelChoice);
  const [language, setLanguage] = useState<string>('en');
  // Another event, channel or language that waits for the answer about unsaved changes.
  const [pendingSwitch, setPendingSwitch] = useState<{
    to: 'event' | 'channel' | 'language';
    value: string;
  } | null>(null);
  // Local toggle override: tracks unsaved active/inactive state per eventType:channel
  const [localToggle, setLocalToggle] = useState<Map<string, boolean>>(new Map());
  const templatePanelRef = useRef<TemplateEditPanelHandle>(null);
  const [statusMessage, setStatusMessage] = useState({ success: '', error: '' });
  const [templatePending, setTemplatePending] = useState<TemplatePanelPending>({
    write: false,
    preview: false,
  });
  const [templateDirty, setTemplateDirty] = useState(false);

  const hasToggle = toggleEndpoint != null && toggleQueryKey != null && enabledMap != null;

  // Unsaved changes are differences from the stored values, never "a change event fired":
  // the template panel compares its fields with the loaded template, a toggle counts only
  // while it differs from the stored state, and the settings extra compares itself.
  const toggleDirty =
    hasToggle &&
    [...localToggle].some(([key, on]) => on !== (enabledMap.get(key) ?? defaultEnabled ?? false));
  const extraDirty =
    selectedEvent !== '' && (isSettingsExtraDirty?.({ selectedEvent, channel }) ?? false);
  const isDirty = templateDirty || toggleDirty || extraDirty;
  const dirtyRef = useRef(false);
  dirtyRef.current = isDirty;

  // Leaving the page asks first (UnsavedChangesQuestion).
  useUnsavedChanges(isDirty);

  const [switchSaving, setSwitchSaving] = useState(false);

  function isEventOn(et: string): boolean {
    if (eventSwitch == null) return true;
    return eventSwitch.isRequired(et) || (eventSwitch.enabledMap.get(et) ?? true);
  }

  async function changeEventSwitch(et: string, enabled: boolean): Promise<void> {
    if (eventSwitch == null) return;
    setSwitchSaving(true);
    try {
      await eventSwitch.onChange(et, enabled);
      void queryClient.invalidateQueries({ queryKey: ['audit', 'notification_template'] });
      setStatusMessage({
        success: enabled ? t('notifications.eventTurnedOn') : t('notifications.eventTurnedOff'),
        error: '',
      });
    } catch (err) {
      setStatusMessage({ success: '', error: getErrorMessage(err, t) });
    } finally {
      setSwitchSaving(false);
    }
  }

  const selectionComplete = selectedEvent !== '';
  const variables = [...COMMON_VARIABLES, ...(TEMPLATE_VARIABLES[selectedEvent] ?? [])];

  const onSelectEvent = useCallback((et: string) => {
    if (dirtyRef.current) {
      setPendingSwitch({ to: 'event', value: et });
      return;
    }
    setSelectedEvent(et);
  }, []);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_1fr]">
      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{sidebarTitle}</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <SideList
              aria-label={sidebarTitle}
              className="max-h-[400px] overflow-y-auto px-4 pb-4 md:max-h-[600px]"
              value={selectedEvent}
              onChange={onSelectEvent}
              groups={sections.map((section) => ({
                title: section.title,
                items: section.events.map((et) => {
                  const anyEnabled = hasToggle
                    ? (channelsFor?.(et) ?? channels).some((ch) => {
                        const key = `${et}:${ch}`;
                        return (
                          localToggle.get(key) ?? enabledMap.get(key) ?? defaultEnabled ?? false
                        );
                      })
                    : false;
                  return {
                    value: et,
                    label: eventName(t, et),
                    hint: et,
                    trailing: (
                      <>
                        {hasToggle && <StatusDot tone={anyEnabled ? 'success' : 'faint'} />}
                        {eventSwitch != null && (
                          <StatusDot
                            tone={isEventOn(et) ? 'success' : 'faint'}
                            testId={`event-switch-dot-${et}`}
                          />
                        )}
                      </>
                    ),
                  };
                }),
              }))}
            />
          </CardContent>
        </Card>
      </div>

      <div className="min-w-0 space-y-4">
        {!selectionComplete && (
          <Card>
            <CardContent className="p-6 text-center text-sm text-muted-foreground">
              {emptyMessage}
            </CardContent>
          </Card>
        )}

        {selectionComplete &&
          (() => {
            const toggleKey = `${selectedEvent}:${channel}`;
            const templateLocked =
              canWrite && isSecurityTemplateEventType(selectedEvent) && !canWriteSecurityTemplates;
            const canWriteTemplate = canWrite && !templateLocked;
            const isActive = hasToggle
              ? (localToggle.get(toggleKey) ?? enabledMap.get(toggleKey) ?? defaultEnabled ?? false)
              : true;
            return (
              <>
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 md:gap-4">
                  <h3 className="text-lg font-semibold">
                    <PlainName name={eventName(t, selectedEvent)} code={selectedEvent} />
                  </h3>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => {
                        templatePanelRef.current?.preview();
                      }}
                      disabled={templatePending.preview}
                    >
                      {t('notifications.preview')}
                    </Button>
                    {canWriteTemplate && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          templatePanelRef.current?.reset();
                        }}
                        disabled={templatePending.write}
                      >
                        {t('notifications.resetToDefault')}
                      </Button>
                    )}
                    {canWriteTemplate && (
                      <Button
                        onClick={() => {
                          templatePanelRef.current?.save();
                        }}
                        disabled={!isDirty || templatePending.write}
                      >
                        {t('notifications.save')}
                      </Button>
                    )}
                  </div>
                </div>
                {statusMessage.success !== '' && (
                  <StatusMessage tone="success">{statusMessage.success}</StatusMessage>
                )}
                {statusMessage.error !== '' && (
                  <StatusMessage tone="error">{statusMessage.error}</StatusMessage>
                )}
                <Card>
                  <CardContent className="p-6 space-y-4">
                    <div className="grid gap-4 sm:grid-cols-3 items-start">
                      {eventSwitch != null &&
                        (() => {
                          const required = eventSwitch.isRequired(selectedEvent);
                          const on = isEventOn(selectedEvent);
                          return (
                            <FormField
                              id="event-switch"
                              as="custom"
                              label={on ? t('common.active') : t('common.inactive')}
                              tip={
                                required ? eventSwitch.requiredTooltip : eventSwitch.switchTooltip
                              }
                            >
                              <div className="flex h-10 items-center">
                                <Toggle
                                  id="event-switch"
                                  // The visible label is the state (Active or Inactive); the
                                  // name says what the switch controls.
                                  aria-label={t('notifications.eventToggleLabel', {
                                    event: eventName(t, selectedEvent),
                                  })}
                                  checked={on}
                                  disabled={
                                    required || !eventSwitch.canEdit || !canWrite || switchSaving
                                  }
                                  onCheckedChange={(next) => {
                                    void changeEventSwitch(selectedEvent, next);
                                  }}
                                />
                              </div>
                            </FormField>
                          );
                        })()}
                      <FormField
                        id="event-channel"
                        as="group"
                        label={t('notifications.channel')}
                        tip={channelTooltip}
                      >
                        <SegmentedControl
                          aria-label={t('notifications.channel')}
                          className="w-full"
                          value={channel}
                          onValueChange={(next) => {
                            if (isDirty) setPendingSwitch({ to: 'channel', value: next });
                            else setChannel(next);
                          }}
                          options={eventChannels.map((ch) => ({
                            value: ch,
                            label: CHANNEL_LABELS[ch] ?? ch,
                          }))}
                        />
                      </FormField>
                      {hasToggle && (
                        <FormField
                          id="event-channel-active"
                          as="group"
                          label={isActive ? t('common.active') : t('common.inactive')}
                        >
                          <div className="flex h-10 items-center">
                            <Toggle
                              aria-label={t('notifications.channelToggleLabel', {
                                event: eventName(t, selectedEvent),
                                channel: CHANNEL_LABELS[channel] ?? channel,
                              })}
                              checked={isActive}
                              disabled={!canWrite}
                              onCheckedChange={() => {
                                setLocalToggle((prev) => {
                                  const next = new Map(prev);
                                  next.set(toggleKey, !isActive);
                                  return next;
                                });
                              }}
                            />
                          </div>
                        </FormField>
                      )}
                      <FormField id="event-language" label={t('notifications.language')}>
                        <LanguageSelect
                          id="event-language"
                          value={language}
                          onChange={(next) => {
                            // Only the text belongs to a language.
                            if (templateDirty) setPendingSwitch({ to: 'language', value: next });
                            else setLanguage(next);
                          }}
                        />
                      </FormField>
                    </div>

                    <div className={!isActive ? 'opacity-50 pointer-events-none' : ''}>
                      <FieldLock locked={!canWrite}>
                        {renderSettingsExtra?.({
                          selectedEvent,
                          channel,
                          language,
                        })}
                      </FieldLock>
                    </div>
                  </CardContent>
                </Card>

                {renderEventExtra?.(selectedEvent)}

                {templateLocked && (
                  <p
                    className="text-sm text-muted-foreground"
                    data-testid="security-template-locked"
                  >
                    {t('notifications.securityTemplateLocked')}
                  </p>
                )}
                <FieldLock locked={!canWriteTemplate}>
                  <TemplateEditPanel
                    ref={templatePanelRef}
                    disabled={!isActive || templateLocked}
                    key={`${selectedEvent}:${channel}:${language}`}
                    eventType={selectedEvent}
                    channel={channel as 'email' | 'sms' | 'webhook'}
                    language={language}
                    variables={variables}
                    onDirtyChange={setTemplateDirty}
                    onStatusChange={setStatusMessage}
                    onPendingChange={setTemplatePending}
                    onSave={
                      onSave != null
                        ? async (template) => {
                            const toggleVal = localToggle.get(toggleKey);
                            const savingAsInactive = hasToggle && toggleVal === false;

                            let stored: Awaited<ReturnType<typeof onSave>> = null;
                            if (savingAsInactive) {
                              // An edited text first: a refused one leaves the event on.
                              if (template != null) {
                                stored = await api.put<{
                                  subject: string | null;
                                  bodyHtml: string | null;
                                }>('/v1/notification-templates', {
                                  eventType: selectedEvent,
                                  channel,
                                  language,
                                  ...template,
                                });
                              }
                              // Delete the setting from DB when deactivating
                              await api.delete(
                                `${toggleEndpoint}?eventType=${encodeURIComponent(selectedEvent)}&channel=${encodeURIComponent(channel)}`,
                              );
                              await queryClient.refetchQueries({ queryKey: toggleQueryKey });
                              void queryClient.invalidateQueries({
                                queryKey: ['audit', 'notification_template'],
                              });
                              setStatusMessage({
                                success: t('notifications.templateDeactivated'),
                                error: '',
                              });
                            } else {
                              stored = await onSave({
                                eventType: selectedEvent,
                                channel,
                                language,
                                template,
                              });
                              setStatusMessage({
                                success: t('notifications.templateSaved'),
                                error: '',
                              });
                            }
                            setLocalToggle((prev) => {
                              const next = new Map(prev);
                              next.delete(toggleKey);
                              return next;
                            });
                            return stored;
                          }
                        : undefined
                    }
                  />
                </FieldLock>
              </>
            );
          })()}
      </div>

      <ConfirmDialog
        open={pendingSwitch != null}
        onOpenChange={(open) => {
          if (!open) setPendingSwitch(null);
        }}
        title={t('common.unsavedChangesTitle')}
        description={t('common.unsavedChangesDescription')}
        confirmLabel={t('common.leaveWithoutSaving')}
        cancelLabel={t('common.keepEditing')}
        onConfirm={() => {
          if (pendingSwitch == null) return;
          const { to, value } = pendingSwitch;
          if (to === 'language') {
            setLanguage(value);
          } else {
            if (to === 'event') setSelectedEvent(value);
            else setChannel(value);
            setLocalToggle(new Map());
          }
          setPendingSwitch(null);
        }}
      />
    </div>
  );
}
