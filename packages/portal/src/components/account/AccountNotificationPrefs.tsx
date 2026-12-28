// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Fragment, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { InfoNote } from '@/components/ui/info-note';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SavedMessage } from '@/components/saved-message';
import { Tooltip } from '@/components/ui/tooltip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { SaveError } from '@/components/ui/field-error';
import { useLoadedValues } from '@/hooks/use-loaded-values';

// Notification preferences per event and channel (discussion 56). The operator
// decides first: an event it turned off is not listed, a mandatory one is shown
// on and locked. The web portal manages email and SMS; native push is the mobile
// app's. Only channels the operator has configured are shown.

type Channel = 'email' | 'sms';
const PORTAL_CHANNELS: readonly Channel[] = ['email', 'sms'];

interface ChannelState {
  enabled: boolean;
  mandatory: boolean;
}

interface PreferenceEvent {
  eventType: string;
  group: string;
  email: ChannelState;
  sms: ChannelState;
}

export interface NotificationPreferences {
  emailEnabled: boolean;
  smsEnabled: boolean;
  channels: { email: boolean; sms: boolean; push: boolean };
  events: PreferenceEvent[];
}

const PATH = '/v1/portal/driver/notification-preferences';
const QUERY_KEY = ['portal-notification-preferences'] as const;

/** The choices of the driver: event type, then channel. */
type Choices = Record<string, Record<Channel, boolean>>;

function toChoices(prefs: NotificationPreferences | undefined): Choices {
  return Object.fromEntries(
    (prefs?.events ?? []).map((e) => [e.eventType, { email: e.email.enabled, sms: e.sms.enabled }]),
  );
}

export function AccountNotificationPrefs(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const driverId = useAuth((s) => s.driver?.id ?? '');
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => api.get<NotificationPreferences>(PATH),
  });
  const loaded = query.data;
  // The app changes the same settings: a choice nobody touched here follows them.
  const [choices, setChoices, takeNextLoad, base] = useLoadedValues(toChoices(loaded), undefined, {
    recordId: driverId,
  });
  const [switchTouched, setSwitchTouched] = useState<Partial<Record<Channel, boolean>>>({});
  const [saveResult, setSaveResult] = useState<
    { kind: 'success' } | { kind: 'error'; text: string } | null
  >(null);
  const [loading, setLoading] = useState(false);

  // What the operator offers comes from the server, what the driver chose from the form.
  const events = useMemo(
    () =>
      (loaded?.events ?? []).map((e): PreferenceEvent => {
        const chosen = choices[e.eventType];
        const cell = (channel: Channel): ChannelState =>
          chosen == null || e[channel].mandatory
            ? e[channel]
            : { ...e[channel], enabled: chosen[channel] };
        return { ...e, email: cell('email'), sms: cell('sms') };
      }),
    [loaded, choices],
  );

  const channels = PORTAL_CHANNELS.filter((channel) => loaded?.channels[channel] === true);

  // The "All" checkbox of a channel: checked when every optional event is on,
  // mixed when some are.
  function allState(channel: Channel): { checked: boolean; indeterminate: boolean } {
    const optional = events.filter((e) => !e[channel].mandatory);
    const on = optional.filter((e) => e[channel].enabled).length;
    if (optional.length === 0) return { checked: true, indeterminate: false };
    return { checked: on === optional.length, indeterminate: on > 0 && on < optional.length };
  }

  function choose(eventTypes: string[], channel: Channel, enabled: boolean): void {
    setChoices((prev) => {
      const next = { ...prev };
      for (const eventType of eventTypes) {
        const cells = next[eventType];
        if (cells != null) next[eventType] = { ...cells, [channel]: enabled };
      }
      return next;
    });
  }

  function setAll(channel: Channel, enabled: boolean): void {
    setSwitchTouched((prev) => ({ ...prev, [channel]: enabled }));
    choose(
      events.filter((e) => !e[channel].mandatory).map((e) => e.eventType),
      channel,
      enabled,
    );
  }

  const groups = useMemo(() => {
    const out: Array<{ group: string; events: PreferenceEvent[] }> = [];
    for (const e of events) {
      const last = out.at(-1);
      if (last?.group === e.group) last.events.push(e);
      else out.push({ group: e.group, events: [e] });
    }
    return out;
  }, [events]);

  const hasMandatory = events.some((e) => channels.some((c) => e[c].mandatory));

  async function handleSave(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (loaded == null) return;
    setSaveResult(null);
    setLoading(true);
    try {
      const changes: Array<{ eventType: string; channel: Channel; enabled: boolean }> = [];
      for (const ev of events) {
        for (const channel of channels) {
          if (ev[channel].mandatory) continue;
          const { enabled } = ev[channel];
          // The switch of the channel sets every event, so one set back after it is sent as well.
          const switched = switchTouched[channel] != null && switchTouched[channel] !== enabled;
          if (switched || base[ev.eventType]?.[channel] !== enabled) {
            changes.push({ eventType: ev.eventType, channel, enabled });
          }
        }
      }
      const body: Record<string, unknown> = {};
      if (switchTouched.email != null) body['emailEnabled'] = switchTouched.email;
      if (switchTouched.sms != null) body['smsEnabled'] = switchTouched.sms;
      if (changes.length > 0) body['events'] = changes;
      const saved = await api.put<NotificationPreferences>(PATH, body);
      takeNextLoad(choices);
      queryClient.setQueryData(QUERY_KEY, saved);
      setSwitchTouched({});
      setSaveResult({ kind: 'success' });
    } catch (err) {
      setSaveResult({ kind: 'error', text: getErrorMessage(err, t, 'profile.preferencesFailed') });
    } finally {
      setLoading(false);
    }
  }

  const channelLabel = (channel: Channel): string => t(`notificationPrefs.channels.${channel}`);
  const eventLabel = (eventType: string): string => t(`notificationPrefs.events.${eventType}`);

  return (
    <form noValidate onSubmit={(e) => void handleSave(e)} className="space-y-4">
      {query.isLoadingError && (
        <SaveError>{getErrorMessage(query.error, t, 'profile.preferencesFailed')}</SaveError>
      )}
      {loaded != null && channels.length === 0 && (
        <InfoNote>{t('notificationPrefs.noChannels')}</InfoNote>
      )}
      {loaded != null && channels.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">{t('notificationPrefs.intro')}</p>
          <Table data-testid="notification-matrix">
            <TableHeader>
              <TableRow>
                <TableHead>{t('notificationPrefs.notification')}</TableHead>
                {channels.map((channel) => (
                  <TableHead key={channel} className="w-20 text-center">
                    {channelLabel(channel)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell className="font-medium">
                  {t('notificationPrefs.allNotifications')}
                </TableCell>
                {channels.map((channel) => {
                  const state = allState(channel);
                  return (
                    <TableCell key={channel} className="text-center">
                      <Checkbox
                        aria-label={t('notificationPrefs.allChannelLabel', {
                          channel: channelLabel(channel),
                        })}
                        checked={state.checked}
                        indeterminate={state.indeterminate}
                        onChange={() => {
                          setAll(channel, !state.checked);
                        }}
                      />
                    </TableCell>
                  );
                })}
              </TableRow>
              {groups.map(({ group, events: groupEvents }) => (
                <Fragment key={group}>
                  <TableRow divided={false}>
                    <TableHead
                      colSpan={channels.length + 1}
                      scope="colgroup"
                      className="pt-4 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                    >
                      {t(`notificationPrefs.groups.${group}`)}
                    </TableHead>
                  </TableRow>
                  {groupEvents.map((ev) => (
                    <TableRow key={ev.eventType} className="last:border-0">
                      <TableCell>{eventLabel(ev.eventType)}</TableCell>
                      {channels.map((channel) => {
                        const state = ev[channel];
                        const name = t('notificationPrefs.eventChannelLabel', {
                          event: eventLabel(ev.eventType),
                          channel: channelLabel(channel),
                        });
                        const box = (
                          <span className="inline-flex items-center gap-1">
                            <Checkbox
                              aria-label={name}
                              aria-describedby={
                                state.mandatory ? 'notification-required-note' : undefined
                              }
                              checked={state.enabled}
                              disabled={state.mandatory}
                              onChange={(e) => {
                                choose([ev.eventType], channel, e.target.checked);
                              }}
                            />
                            {state.mandatory && (
                              <Lock
                                className="h-3 w-3 text-muted-foreground"
                                aria-label={t('notificationPrefs.required')}
                                data-testid={`required-${ev.eventType}-${channel}`}
                              />
                            )}
                          </span>
                        );
                        return (
                          <TableCell key={channel} className="text-center">
                            {state.mandatory ? (
                              <Tooltip content={t('notificationPrefs.required')}>{box}</Tooltip>
                            ) : (
                              box
                            )}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </Fragment>
              ))}
            </TableBody>
          </Table>
          {hasMandatory && (
            <p id="notification-required-note" className="text-xs text-muted-foreground">
              {t('notificationPrefs.requiredNote')}
            </p>
          )}
          <Button type="submit" className="relative w-full" disabled={loading}>
            <ButtonPendingLabel pending={loading}>{t('common.save')}</ButtonPendingLabel>
          </Button>
          {saveResult?.kind === 'success' && (
            <SavedMessage>{t('profile.preferencesSaved')}</SavedMessage>
          )}
          {saveResult?.kind === 'error' && <SaveError>{saveResult.text}</SaveError>}
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('notificationPrefs.alwaysSentNote')}</p>
    </form>
  );
}
