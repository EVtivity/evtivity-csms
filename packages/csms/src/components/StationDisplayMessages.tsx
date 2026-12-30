// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/cancel-button';
import { RefreshButton } from '@/components/refresh-button';
import { SendButton } from '@/components/send-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { stateTexts } from '@/lib/sort-texts';
import { api, getApiErrorCode } from '@/lib/api';
import { wholeNumberError } from '@/lib/field-checks';
import { getErrorMessage } from '@/lib/error-message';
import { useToast } from '@/components/ui/toast';
import { Select } from '@/components/ui/select';
import { zonedInputToIso } from '@evtivity/lib/timezone';
import { formatDateTime } from '@/lib/timezone';
import {
  OCPP201_MESSAGE_CONTENT_MAX_LENGTH,
  OCPP21_ONLY_MESSAGE_FORMATS,
  OCPP21_ONLY_MESSAGE_STATES,
} from '@evtivity/lib/ocpp-version';
import { Ocpp201Option } from '@/components/ocpp201-option';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { endNotAfterStart } from '@/lib/date-time-range';
import { Textarea } from '@/components/ui/textarea';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { FormField } from '@/components/ui/form-field';
import { useHasPermission } from '@/lib/auth';
import { useListPage } from '@/hooks/use-list-page';

interface DisplayMessage {
  id: number;
  stationId: string;
  ocppMessageId: number;
  priority: string;
  status: string;
  state: string | null;
  format: string;
  language: string | null;
  content: string;
  startDateTime: string | null;
  endDateTime: string | null;
  transactionId: string | null;
  evseId: number | null;
  createdAt: string;
}

interface StationDisplayMessagesProps {
  stationId: string;
  isOnline: boolean;
  timezone: string;
  ocppProtocol?: string | null;
}

const TRANSACTION_NOT_RUNNING = 'MESSAGE_TRANSACTION_NOT_RUNNING';

const PRIORITIES = ['AlwaysFront', 'InFront', 'NormalCycle'] as const;
const FORMATS = ['ASCII', 'HTML', 'URI', 'UTF8', 'QRCODE'] as const;
const STATES = ['Charging', 'Faulted', 'Idle', 'Unavailable', 'Suspended', 'Discharging'] as const;

// 202 body when the station is offline: the OCPP server queued the command
// and sends it on reconnect (same shape as /v1/ocpp/commands).
interface QueuedCommand {
  status: 'queued';
  code: 'COMMAND_QUEUED';
}

function isQueued(result: unknown): result is QueuedCommand {
  return (
    result != null &&
    typeof result === 'object' &&
    (result as { status?: unknown }).status === 'queued'
  );
}

const STATUS_VARIANTS: Record<string, 'default' | 'outline' | 'destructive' | 'secondary'> = {
  pending: 'outline',
  accepted: 'default',
  rejected: 'destructive',
  cleared: 'secondary',
  expired: 'outline',
};

/** The sort keys of `GET /v1/stations/:stationId/display-messages` (`displayMessageListSort in the API`). */
export const DISPLAY_MESSAGE_SORT_KEYS = [
  'messageId',
  'priority',
  'content',
  'format',
  'state',
  'evseId',
  'status',
  'createdAt',
] as const;
export type DisplayMessageSortKey = (typeof DISPLAY_MESSAGE_SORT_KEYS)[number];

export function StationDisplayMessages({
  stationId,
  isOnline,
  timezone,
  ocppProtocol = null,
}: StationDisplayMessagesProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWrite = useHasPermission('stations:write');
  const is201 = ocppProtocol === 'ocpp2.0.1';
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [createOpen, setCreateOpen] = useState(false);
  const [clearTarget, setClearTarget] = useState<DisplayMessage | null>(null);

  // Form state
  const [priority, setPriority] = useState<string>('NormalCycle');
  const [format, setFormat] = useState<string>('UTF8');
  const [content, setContent] = useState('');
  const [language, setLanguage] = useState('');
  const [state, setState] = useState('');
  const [startDateTime, setStartDateTime] = useState('');
  const [endDateTime, setEndDateTime] = useState('');
  const [transactionId, setTransactionId] = useState('');
  const [evseId, setEvseId] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const messagesListSort = useListSort(DISPLAY_MESSAGE_SORT_KEYS, {
    priority: null,
    state: null,
    status: stateTexts(t, ['pending', 'accepted', 'rejected', 'cleared', 'expired']),
  });
  // A new sort starts again at page 1.
  const messagesSort: ListSort<DisplayMessageSortKey> = {
    ...messagesListSort,
    toggle: (key) => {
      setPage(1);
      messagesListSort.toggle(key);
    },
  };
  const messagesSortQuery = new URLSearchParams(messagesListSort.params).toString();

  const {
    data: messagesResponse,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['display-messages', stationId, page, limit, messagesListSort.params],
    queryFn: () =>
      api.get<{ data: DisplayMessage[]; total: number }>(
        `/v1/stations/${stationId}/display-messages?page=${String(page)}&limit=${String(limit)}${messagesSortQuery === '' ? '' : `&${messagesSortQuery}`}`,
      ),
  });

  const messages = messagesResponse?.data ?? [];
  const totalPages = pageCount(messagesResponse?.total ?? 0);

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<DisplayMessage | QueuedCommand>(`/v1/stations/${stationId}/display-messages`, body),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['display-messages', stationId] });
      setCreateOpen(false);
      resetForm();
      setHasSubmitted(false);
      if (isQueued(result))
        toast({ title: t('stations.messageCommandQueued'), variant: 'warning' });
    },
    onError: (err: unknown) => {
      // Shown at its field.
      if (getApiErrorCode(err) === TRANSACTION_NOT_RUNNING) return;
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  const clearMutation = useMutation({
    mutationFn: (messageId: number) =>
      api.delete<{ status: string }>(
        `/v1/stations/${stationId}/display-messages/${String(messageId)}`,
      ),
    onSuccess: (result) => {
      if (isQueued(result))
        toast({ title: t('stations.messageCommandQueued'), variant: 'warning' });
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
    // Also after a refusal: another person may have cleared the message meanwhile.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['display-messages', stationId] });
    },
  });

  const refreshMutation = useMutation({
    mutationFn: () =>
      api.post<{ status: string }>(`/v1/stations/${stationId}/display-messages/refresh`, {}),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['display-messages', stationId] });
      if (isQueued(result))
        toast({ title: t('stations.messageCommandQueued'), variant: 'warning' });
    },
    onError: (err: unknown) => {
      toast({
        // Nothing was shown or cleared, so the text of a sent message does not fit.
        title:
          getApiErrorCode(err) === 'MESSAGE_TIMEOUT'
            ? t('errors.COMMAND_TIMEOUT')
            : getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  function resetForm(): void {
    setPriority('NormalCycle');
    setFormat('UTF8');
    setContent('');
    setLanguage('');
    setState('');
    setStartDateTime('');
    setEndDateTime('');
    setTransactionId('');
    setEvseId('');
  }

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (content.trim() === '') {
      errors.content = t('validation.required');
    } else if (is201 && content.length > OCPP201_MESSAGE_CONTENT_MAX_LENGTH) {
      errors.content = t('validation.maxLength', { max: OCPP201_MESSAGE_CONTENT_MAX_LENGTH });
    }
    if (endNotAfterStart(startDateTime, endDateTime, timezone)) {
      errors.endDateTime = t('validation.endAfterStart');
    }
    if (evseId !== '') {
      const evseError = wholeNumberError(t, evseId, 0, 9999);
      if (evseError != null) errors.evseId = evseError;
    }
    return errors;
  }

  const errors = getValidationErrors();

  function handleCreate(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const body: Record<string, unknown> = {
      priority,
      format,
      content,
    };
    if (language !== '') body['language'] = language;
    if (state !== '') body['state'] = state;
    if (startDateTime !== '') body['startDateTime'] = zonedInputToIso(startDateTime, timezone);
    if (endDateTime !== '') body['endDateTime'] = zonedInputToIso(endDateTime, timezone);
    if (transactionId !== '') body['transactionId'] = transactionId;
    if (evseId !== '') body['evseId'] = Number(evseId);
    createMutation.mutate(body);
  }

  return (
    <>
      <TabPanel
        title={t('stations.displayMessages')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        isEmpty={messages.length === 0}
        emptyMessage={t('stations.noDisplayMessages')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {canWrite && (
              <RefreshButton
                label={t('stations.refreshMessages')}
                pending={refreshMutation.isPending}
                disabled={!isOnline}
                isPending={refreshMutation.isPending}
                onClick={() => {
                  refreshMutation.mutate();
                }}
              />
            )}
            <SendButton
              access="stations:write"
              label={t('stations.sendMessage')}
              disabled={!isOnline}
              onClick={() => {
                resetForm();
                createMutation.reset();
                setHasSubmitted(false);
                setCreateOpen(true);
              }}
            />
          </div>
        }
      >
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="messageId" sort={messagesSort}>
                  {t('stations.messageId')}
                </SortableTableHead>
                <SortableTableHead sortKey="priority" sort={messagesSort}>
                  {t('stations.messagePriority')}
                </SortableTableHead>
                <SortableTableHead sortKey="content" sort={messagesSort}>
                  {t('stations.messageContent')}
                </SortableTableHead>
                <SortableTableHead sortKey="format" sort={messagesSort}>
                  {t('stations.messageFormat')}
                </SortableTableHead>
                <SortableTableHead sortKey="state" sort={messagesSort}>
                  {t('stations.messageState')}
                </SortableTableHead>
                <SortableTableHead sortKey="evseId" sort={messagesSort}>
                  EVSE
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={messagesSort}>
                  {t('common.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={messagesSort}>
                  {t('common.created')}
                </SortableTableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {messages.map((msg) => (
                <TableRow key={msg.id}>
                  <TableCell>{String(msg.ocppMessageId)}</TableCell>
                  <TableCell>{msg.priority}</TableCell>
                  <TableCell className="max-w-[200px] truncate">{msg.content}</TableCell>
                  <TableCell>{msg.format}</TableCell>
                  <TableCell>{msg.state ?? '-'}</TableCell>
                  <TableCell>{msg.evseId != null ? String(msg.evseId) : '-'}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANTS[msg.status] ?? 'outline'}>
                      {stateText(t, msg.status)}
                    </Badge>
                  </TableCell>
                  <TableCell>{formatDateTime(msg.createdAt, timezone)}</TableCell>
                  <TableCell>
                    {msg.status === 'accepted' && (
                      // Enabled offline too: the OCPP server queues the clear
                      // and sends it when the station reconnects.
                      <RemoveIconButton
                        access="stations:write"
                        title={t('stations.clearMessage')}
                        subject={String(msg.ocppMessageId)}
                        disabled={clearMutation.isPending}
                        onClick={() => {
                          setClearTarget(msg);
                        }}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4">
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        </>
      </TabPanel>

      {/* Create Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('stations.sendMessage')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} noValidate className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField id="display-msg-priority" label={t('stations.messagePriority')}>
                <Select
                  id="display-msg-priority"
                  value={priority}
                  onChange={(e) => {
                    setPriority(e.target.value);
                  }}
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="display-msg-format" label={t('stations.messageFormat')}>
                <Select
                  id="display-msg-format"
                  value={format}
                  onChange={(e) => {
                    setFormat(e.target.value);
                  }}
                >
                  {FORMATS.map((f) => (
                    <Ocpp201Option
                      key={f}
                      value={f}
                      unavailable={is201 && OCPP21_ONLY_MESSAGE_FORMATS.includes(f)}
                    />
                  ))}
                </Select>
              </FormField>
            </div>
            <FormField
              id="msg-content"
              label={t('stations.messageContent')}
              error={hasSubmitted && errors.content}
            >
              <Textarea
                id="msg-content"
                value={content}
                onChange={(e) => {
                  setContent(e.target.value);
                }}
                maxLength={1024}
                rows={3}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField id="msg-language" label={t('stations.messageLanguage')}>
                <Input
                  id="msg-language"
                  value={language}
                  onChange={(e) => {
                    setLanguage(e.target.value);
                  }}
                  placeholder="en"
                  maxLength={8}
                />
              </FormField>
              <FormField id="display-msg-state" label={t('stations.messageState')}>
                <Select
                  id="display-msg-state"
                  value={state}
                  onChange={(e) => {
                    setState(e.target.value);
                  }}
                >
                  <option value="">-</option>
                  {STATES.map((s) => (
                    <Ocpp201Option
                      key={s}
                      value={s}
                      unavailable={is201 && OCPP21_ONLY_MESSAGE_STATES.includes(s)}
                    />
                  ))}
                </Select>
              </FormField>
            </div>
            <DateTimeRangeControl
              id="msg-time"
              from={startDateTime}
              to={endDateTime}
              onFromChange={setStartDateTime}
              onToChange={setEndDateTime}
              labels={{ from: t('stations.messageStartTime'), to: t('stations.messageEndTime') }}
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="msg-transaction-id"
                label={t('stations.messageTransactionId')}
                error={
                  getApiErrorCode(createMutation.error) === TRANSACTION_NOT_RUNNING &&
                  createMutation.variables?.['transactionId'] === transactionId &&
                  getErrorMessage(createMutation.error, t)
                }
              >
                <Input
                  id="msg-transaction-id"
                  value={transactionId}
                  onChange={(e) => {
                    setTransactionId(e.target.value);
                  }}
                  maxLength={36}
                />
              </FormField>
              <FormField
                id="msg-evse-id"
                label={t('stations.messageEvseId')}
                error={hasSubmitted && errors.evseId}
              >
                <Input
                  id="msg-evse-id"
                  type="number"
                  value={evseId}
                  onChange={(e) => {
                    setEvseId(e.target.value);
                  }}
                  min={0}
                />
              </FormField>
            </div>
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setCreateOpen(false);
                }}
              />
              <Button
                className="relative"
                type="submit"
                disabled={createMutation.isPending || content.trim() === ''}
              >
                <ButtonPendingLabel pending={createMutation.isPending}>
                  {t('common.send')}
                </ButtonPendingLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Clear Confirm Dialog */}
      <ConfirmDialog
        open={clearTarget != null}
        onOpenChange={(open) => {
          if (!open) setClearTarget(null);
        }}
        title={t('stations.clearMessage')}
        description={t('stations.confirmClearMessage')}
        confirmLabel={t('stations.clearMessage')}
        onConfirm={() => {
          if (clearTarget != null) {
            clearMutation.mutate(clearTarget.id);
          }
        }}
      />
    </>
  );
}
