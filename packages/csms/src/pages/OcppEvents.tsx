// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { EventSettingsLayout } from '@/components/EventSettingsLayout';
import { api } from '@/lib/api';
import {
  OCPP_COMMON_EVENTS,
  OCPP_16_EVENTS,
  OCPP_2X_EVENTS,
  OCPP_21_EVENTS,
} from '@/lib/template-variables';
import { ErrorState } from '@/components/ui/content-state';
import { FormField } from '@/components/ui/form-field';

const CHANNELS = ['email', 'webhook'] as const;

interface OcppEventSetting {
  id: number;
  eventType: string;
  recipient: string;
  channel: string;
  templateHtml: string | null;
  language: string | null;
}

interface SavedOcppEventSetting extends OcppEventSetting {
  template?: { subject: string | null; bodyHtml: string | null };
}

export function OcppEvents(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  // The recipient of one event and channel (`key`): as typed, and as stored when read.
  const [field, setField] = useState({ key: '', recipient: '', loaded: '' });

  const {
    data: eventSettings,
    isLoadingError,
    refetch,
  } = useQuery({
    queryKey: ['ocpp-event-settings'],
    queryFn: () => api.get<OcppEventSetting[]>('/v1/ocpp-event-settings'),
  });

  // Never the event types without their recipients: each would look turned off.
  if (isLoadingError) {
    return (
      <ErrorState
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  // Key by "eventType:channel" for per-channel enabled state and recipient lookup
  const enabledMap = new Map<string, boolean>();
  const recipientMap = new Map<string, string>();
  if (eventSettings != null) {
    for (const s of eventSettings) {
      const key = `${s.eventType}:${s.channel}`;
      enabledMap.set(key, true);
      recipientMap.set(key, s.recipient);
    }
  }

  return (
    <EventSettingsLayout
      sidebarTitle={t('notifications.ocppEvents')}
      emptyMessage={t('notifications.selectOcppEvent')}
      sections={[
        { title: t('notifications.ocppCommonEvents'), events: OCPP_COMMON_EVENTS },
        { title: t('notifications.ocpp16Events'), events: OCPP_16_EVENTS },
        { title: t('notifications.ocpp2xEvents'), events: OCPP_2X_EVENTS },
        { title: t('notifications.ocpp21Events'), events: OCPP_21_EVENTS },
      ]}
      channels={CHANNELS}
      toggleEndpoint="/v1/ocpp-event-settings"
      toggleQueryKey={['ocpp-event-settings']}
      enabledMap={enabledMap}
      defaultEnabled={false}
      renderSettingsExtra={({ selectedEvent, channel }) => {
        const settingKey = `${selectedEvent}:${channel}`;
        // Another selection starts from its stored recipient. A changed stored
        // recipient (a save, a deactivation, another person) shows too, unless
        // one is being typed.
        const stored = recipientMap.get(settingKey) ?? '';
        if (eventSettings != null && (field.key !== settingKey || field.loaded !== stored)) {
          const typed = field.key === settingKey && field.recipient !== field.loaded;
          setField({
            key: settingKey,
            loaded: stored,
            recipient: typed ? field.recipient : stored,
          });
        }

        return (
          <FormField
            id="ocpp-event-recipient"
            label={
              channel === 'webhook'
                ? t('notifications.webhookUrlLabel')
                : t('notifications.recipientLabel')
            }
          >
            <Input
              id="ocpp-event-recipient"
              value={field.recipient}
              onChange={(e) => {
                const recipient = e.target.value;
                setField((current) => ({ ...current, recipient }));
              }}
              placeholder={
                channel === 'webhook'
                  ? 'https://example.com/webhook'
                  : t('notifications.recipientPlaceholder')
              }
            />
          </FormField>
        );
      }}
      isSettingsExtraDirty={({ selectedEvent, channel }) =>
        field.key === `${selectedEvent}:${channel}` && field.recipient !== field.loaded
      }
      onSave={async ({ eventType, channel, language, template }) => {
        if (field.recipient.trim() === '') {
          throw new Error(
            channel === 'webhook'
              ? t('notifications.webhookUrlRequired')
              : t('notifications.recipientRequired'),
          );
        }
        const saved = await api.put<SavedOcppEventSetting>('/v1/ocpp-event-settings', {
          eventType,
          // Only what was edited goes, so what another person changed stays.
          ...(field.recipient !== field.loaded ? { recipient: field.recipient } : {}),
          channel,
          language,
          ...(template != null ? { template: { language, ...template } } : {}),
        });
        await queryClient.invalidateQueries({ queryKey: ['ocpp-event-settings'] });
        return saved.template ?? null;
      }}
    />
  );
}
