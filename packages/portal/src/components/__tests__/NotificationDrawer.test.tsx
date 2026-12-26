// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock } = vi.hoisted(() => ({
  getMock: vi.fn().mockResolvedValue({ data: [], total: 0 }),
}));

vi.mock('@/lib/api', () => ({
  api: {
    get: getMock,
    post: vi.fn().mockResolvedValue({ success: true }),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

import { MemoryRouter } from 'react-router';
import { NotificationDrawer } from '../NotificationDrawer';

/** The list page size the test DOM reads: the default 10. */
const NOTIFICATIONS_PAGE_SIZE = 10;

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </MemoryRouter>
    );
  };
}

describe('NotificationDrawer', () => {
  afterEach(() => {
    cleanup();
  });

  it('does not render when closed', () => {
    const { container } = render(<NotificationDrawer open={false} onClose={() => {}} />, {
      wrapper: createWrapper(),
    });
    expect(container.querySelector('[class*="fixed"]')).toBeNull();
  });

  it('renders overlay and panel when open', () => {
    render(<NotificationDrawer open={true} onClose={() => {}} />, { wrapper: createWrapper() });
    expect(screen.getByText('notifications.title')).toBeTruthy();
  });

  it('calls onClose when close button is clicked', () => {
    const onClose = vi.fn();
    render(<NotificationDrawer open={true} onClose={onClose} />, { wrapper: createWrapper() });
    const closeButton = screen.getByLabelText('common.close');
    closeButton.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows loading, then the empty state when no notifications', async () => {
    render(<NotificationDrawer open={true} onClose={() => {}} />, { wrapper: createWrapper() });
    expect(screen.getByRole('status')).toBeTruthy();
    expect((await screen.findByTestId('empty-state')).textContent).toBe(
      'notifications.noNotifications',
    );
  });

  it('pages the notifications: Next asks for page 2', async () => {
    const rows = Array.from({ length: NOTIFICATIONS_PAGE_SIZE }, (_, i) => ({
      id: i + 1,
      channel: 'email',
      subject: `Notice ${String(i + 1)}`,
      eventType: null,
      createdAt: new Date().toISOString(),
    }));
    getMock.mockResolvedValue({ data: rows, total: NOTIFICATIONS_PAGE_SIZE + 5 });
    render(<NotificationDrawer open={true} onClose={() => {}} />, { wrapper: createWrapper() });
    expect(await screen.findByText('Notice 1')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith(
      `/v1/portal/notifications?page=1&limit=${String(NOTIFICATIONS_PAGE_SIZE)}`,
    );
    fireEvent.click(screen.getByText('common.next'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        `/v1/portal/notifications?page=2&limit=${String(NOTIFICATIONS_PAGE_SIZE)}`,
      );
    });
  });

  it('shows what a notice says, and opens the reservation it is about', async () => {
    getMock.mockResolvedValue({
      data: [
        {
          id: 1,
          channel: 'push',
          subject: 'Reservation created',
          body: 'CS-1 is reserved for you until 18:00.',
          reservationId: 'rsv_1',
          eventType: 'reservation.Created',
          createdAt: new Date().toISOString(),
        },
      ],
      total: 1,
    });
    render(<NotificationDrawer open={true} onClose={() => {}} />, { wrapper: createWrapper() });
    expect(await screen.findByText('CS-1 is reserved for you until 18:00.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'notifications.openReservation' });
    expect(link.getAttribute('href')).toBe('/reservations/rsv_1');
  });

  it.each([
    [{ sessionId: 'ses_1' }, 'openSession', '/sessions/ses_1'],
    [{ supportCaseId: 'cas_1' }, 'openSupportCase', '/support/cas_1'],
    [{ invoiceId: 'inv_1' }, 'openInvoice', '/account/invoices/inv_1'],
    [{ stationId: 'CS 1/A?' }, 'openCharger', '/start/CS%201%2FA%3F'],
    [{ eventType: 'fleet.InvitationExistingDriver' }, 'openInvitations', '/fleet-invitations'],
  ])('opens what a notice is about (%o)', async (fields, label, href) => {
    getMock.mockResolvedValue({
      data: [
        { id: 1, channel: 'push', subject: 'S', createdAt: new Date().toISOString(), ...fields },
      ],
      total: 1,
    });
    render(<NotificationDrawer open={true} onClose={() => {}} />, { wrapper: createWrapper() });
    const link = await screen.findByRole('link', { name: `notifications.${label}` });
    expect(link.getAttribute('href')).toBe(href);
  });
});
