// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useListPage } from '@/hooks/use-list-page';

interface Notification {
  id: number;
  channel: string;
  subject: string | null;
  /** The message itself, codes and links with a token removed. */
  body?: string | null;
  // What the notification is about.
  reservationId?: string | null;
  sessionId?: string | null;
  supportCaseId?: string | null;
  invoiceId?: string | null;
  stationId?: string | null;
  eventType: string | null;
  createdAt: string;
}

interface NotificationsResponse {
  data: Notification[];
  total: number;
}

/** The page of what a notification is about, null when there is none. */
function subjectLink(n: Notification): { to: string; label: string } | null {
  if (n.reservationId != null)
    return { to: `/reservations/${n.reservationId}`, label: 'notifications.openReservation' };
  if (n.supportCaseId != null)
    return { to: `/support/${n.supportCaseId}`, label: 'notifications.openSupportCase' };
  if (n.invoiceId != null)
    return { to: `/account/invoices/${n.invoiceId}`, label: 'notifications.openInvoice' };
  if (n.sessionId != null)
    return { to: `/sessions/${n.sessionId}`, label: 'notifications.openSession' };
  if (n.stationId != null)
    return { to: `/start/${encodeURIComponent(n.stationId)}`, label: 'notifications.openCharger' };
  if (n.eventType === 'fleet.InvitationExistingDriver')
    return { to: '/fleet-invitations', label: 'notifications.openInvitations' };
  return null;
}

function relativeTime(dateStr: string, locale: string): string {
  const diffSeconds = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (diffSeconds < 60) return formatter.format(-diffSeconds, 'second');
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return formatter.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return formatter.format(-hours, 'hour');
  const days = Math.floor(hours / 24);
  return formatter.format(-days, 'day');
}

interface NotificationDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function NotificationDrawer({ open, onClose }: NotificationDrawerProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { page, setPage, pageSize, pageCount } = useListPage();

  // A reopened drawer starts on the newest notifications.
  useEffect(() => {
    if (open) setPage(1);
  }, [open]);

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-notifications', page, pageSize],
    queryFn: () =>
      api.get<NotificationsResponse>(
        `/v1/portal/notifications?page=${String(page)}&limit=${String(pageSize)}`,
      ),
    enabled: open,
    placeholderData: keepPreviousData,
  });

  const totalPages = pageCount(data?.total ?? 0);
  // The list shrank past the current page: step back to the last page.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    if (!open) return;
    void api.post('/v1/portal/notifications/mark-read', {}).then(() => {
      void queryClient.invalidateQueries({ queryKey: ['portal-notifications-unread'] });
    });
  }, [open, queryClient]);

  const notifications = data?.data ?? [];

  return (
    <Dialog
      open={open}
      variant="sheet"
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader closable>
          <DialogTitle>{t('notifications.title')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {isLoading && <LoadingState />}
          {isError && (
            <ErrorState
              onRetry={() => {
                void refetch();
              }}
            />
          )}
          {!isLoading && !isError && notifications.length === 0 && (
            <EmptyState>{t('notifications.noNotifications')}</EmptyState>
          )}
          <div className="space-y-3">
            {notifications.map((n) => {
              const link = subjectLink(n);
              return (
                <div key={n.id} className="border-b pb-3 last:border-b-0">
                  <p className="text-sm font-medium">{n.subject ?? '-'}</p>
                  {n.body != null && n.body !== '' && n.body !== n.subject && (
                    <p className="text-sm text-muted-foreground wrap-anywhere">{n.body}</p>
                  )}
                  {link != null && (
                    <Link
                      to={link.to}
                      className="text-sm text-link hover:underline"
                      onClick={onClose}
                    >
                      {t(link.label)}
                    </Link>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {relativeTime(n.createdAt, i18n.language)}
                  </p>
                </div>
              );
            })}
          </div>
          <div className="mt-4">
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
