// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { api } from '@/lib/api';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';

interface Notification {
  id: number;
  channel: string;
  subject: string | null;
  eventType: string | null;
  createdAt: string;
}

interface NotificationsResponse {
  data: Notification[];
  total: number;
}

/** Notifications per page of the drawer. */
export const NOTIFICATIONS_PAGE_SIZE = 20;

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

export function NotificationDrawer({
  open,
  onClose,
}: NotificationDrawerProps): React.JSX.Element | null {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);

  // A reopened drawer starts on the newest notifications.
  useEffect(() => {
    if (open) setPage(1);
  }, [open]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['portal-notifications', page],
    queryFn: () =>
      api.get<NotificationsResponse>(
        `/v1/portal/notifications?page=${String(page)}&limit=${String(NOTIFICATIONS_PAGE_SIZE)}`,
      ),
    enabled: open,
    placeholderData: keepPreviousData,
  });

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / NOTIFICATIONS_PAGE_SIZE));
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

  if (!open) return null;

  const notifications = data?.data ?? [];

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/50" onClick={onClose} role="presentation" />
      <div className="fixed bottom-0 left-0 right-0 z-50 max-h-[80dvh] overflow-y-auto rounded-t-lg bg-background pb-[env(safe-area-inset-bottom,0px)]">
        <div className="sticky top-0 flex items-center justify-between border-b bg-background p-4">
          <h2 className="text-lg font-semibold">{t('notifications.title')}</h2>
          <button
            onClick={onClose}
            className="rounded-full p-1 text-muted-foreground transition-colors hover:text-foreground"
            aria-label={t('common.close')}
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="p-4">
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
            {notifications.map((n) => (
              <div key={n.id} className="border-b pb-3 last:border-b-0">
                <p className="text-sm">{n.subject ?? 'n/a'}</p>
                <p className="text-xs text-muted-foreground">
                  {relativeTime(n.createdAt, i18n.language)}
                </p>
              </div>
            ))}
          </div>
          <div className="mt-4">
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        </div>
      </div>
    </>
  );
}
