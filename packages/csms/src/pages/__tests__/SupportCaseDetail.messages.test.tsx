// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The case detail reads one page of the thread: page 1 the newest messages,
// and page 1 again after a message is sent.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({
  getMock: vi.fn<(url: string) => Promise<unknown>>(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, post: vi.fn().mockResolvedValue({}), patch: vi.fn() } };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/support/MessageThread', () => ({
  CASE_MESSAGE_PAGE_SIZE: 20,
  MessageThread: (props: {
    messages: Array<{ body: string }>;
    messagePage: number;
    messageTotalPages: number;
    onMessagePageChange: (page: number) => void;
    onMessageSent: () => void;
  }) => (
    <div>
      <p>{`page ${String(props.messagePage)} of ${String(props.messageTotalPages)}`}</p>
      {props.messages.map((m) => (
        <p key={m.body}>{m.body}</p>
      ))}
      <button
        type="button"
        onClick={() => {
          props.onMessagePageChange(props.messagePage + 1);
        }}
      >
        next page
      </button>
      <button type="button" onClick={props.onMessageSent}>
        sent
      </button>
    </div>
  ),
}));
vi.mock('@/components/support/CaseInfoSidebar', () => ({ CaseInfoSidebar: () => null }));
vi.mock('@/components/support/SupportCaseAiCard', () => ({
  SupportCaseAiBadge: () => null,
  SupportCaseAiCard: () => null,
}));
vi.mock('@/components/ai/insights/SupportCaseInsights', () => ({
  SupportCaseInsights: () => null,
}));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => null }));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));

import { SupportCaseDetail } from '../SupportCaseDetail';

function caseOn(page: number): Record<string, unknown> {
  return {
    id: 'case_1',
    caseNumber: 'CASE-1',
    subject: 'Overcharged',
    description: 'Charged twice',
    status: 'open',
    category: 'billing_dispute',
    priority: 'medium',
    driverId: null,
    driverName: null,
    stationId: null,
    stationName: null,
    assignedTo: null,
    createdAt: '2026-10-20T10:00:00Z',
    updatedAt: '2026-10-20T10:00:00Z',
    resolvedAt: null,
    messages: [{ id: page, body: page === 1 ? 'newest' : 'older' }],
    messageTotal: 45,
    attachments: [],
    sessions: [],
  };
}

function caseCalls(): string[] {
  return getMock.mock.calls
    .map(([url]) => url)
    .filter((url) => url.startsWith('/v1/support-cases/case_1?'));
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe('SupportCaseDetail message pages', () => {
  it('reads page 1 at the list page size, pages the thread and returns to page 1 after a send', async () => {
    getMock.mockImplementation((url: string) => {
      if (url.startsWith('/v1/support-cases/case_1?')) {
        return Promise.resolve(caseOn(url.includes('page=2') ? 2 : 1));
      }
      if (url === '/v1/security/public') return Promise.resolve({ supportAiEnabled: false });
      return Promise.resolve({ configured: false, data: [] });
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/support-cases/case_1']}>
          <Routes>
            <Route path="/support-cases/:id" element={<SupportCaseDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('newest')).toBeTruthy();
    expect(caseCalls()[0]).toBe('/v1/support-cases/case_1?page=1&limit=10');
    // 45 messages at the default list page size of 10.
    expect(screen.getByText('page 1 of 5')).toBeTruthy();

    fireEvent.click(screen.getByText('next page'));
    expect(await screen.findByText('older')).toBeTruthy();
    expect(caseCalls()).toContain('/v1/support-cases/case_1?page=2&limit=10');

    fireEvent.click(screen.getByText('sent'));
    await waitFor(() => {
      expect(screen.getByText('page 1 of 5')).toBeTruthy();
    });
    expect(await screen.findByText('newest')).toBeTruthy();
  });
});
