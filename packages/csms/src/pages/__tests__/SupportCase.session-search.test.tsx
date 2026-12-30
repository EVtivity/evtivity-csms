// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The session searches of a support case keep the keyboard focus after a pick, a close and a
// removed session.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, patchMock } = vi.hoisted(() => ({ getMock: vi.fn(), patchMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasAllSiteAccess: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, post: () => Promise.resolve({}), patch: patchMock } };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/support/MessageThread', () => ({
  CASE_MESSAGE_PAGE_SIZE: 20,
  MessageThread: () => null,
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

import { SupportCaseCreate } from '../SupportCaseCreate';
import { SupportCaseDetail } from '../SupportCaseDetail';

Element.prototype.scrollIntoView = vi.fn();

const SESSIONS = ['101', '102'].map((transactionId) => ({
  id: `ses_${transactionId}`,
  transactionId,
  stationName: 'CS-1',
  startedAt: '2026-10-20T10:00:00Z',
  currency: 'USD',
}));

const CASE = {
  id: 'case_1',
  caseNumber: 'CASE-1',
  subject: 'Overcharged',
  description: 'Charged twice',
  status: 'open',
  category: 'billing_dispute',
  priority: 'medium',
  createdAt: '2026-10-20T10:00:00Z',
  updatedAt: '2026-10-20T10:00:00Z',
  messages: [],
  messageTotal: 0,
  attachments: [],
  sessions: [],
};

function open(path: string): void {
  getMock.mockImplementation((url: string) => {
    if (url.startsWith('/v1/support-cases/case_1?')) return Promise.resolve(CASE);
    if (url.startsWith('/v1/sessions?')) return Promise.resolve({ data: SESSIONS });
    return Promise.resolve({ data: [], total: 0 });
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/support-cases/new" element={<SupportCaseCreate />} />
          <Route path="/support-cases/:id" element={<SupportCaseDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the session search of a support case', () => {
  it('returns the focus to the add button when it closes', async () => {
    const user = userEvent.setup();
    patchMock.mockResolvedValue({});
    open('/support-cases/case_1');
    const add = await screen.findByRole('button', { name: 'supportCases.addSession' });
    await user.click(add);
    const name = 'supportCases.searchSessionPlaceholder';
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name }));
    await user.click(screen.getByRole('button', { name: 'common.close' }));
    expect(document.activeElement).toBe(add);

    await user.click(add);
    await user.keyboard('10');
    await screen.findAllByRole('option');
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('combobox', { name })).toBeNull();
    });
    expect(patchMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(add);
  });

  it('keeps the focus in the search of a new case, and beside a removed session', async () => {
    const user = userEvent.setup();
    open('/support-cases/new');
    const search = screen.getByRole('combobox', { name: 'supportCases.linkedSessions' });
    await user.click(search);
    for (let i = 0; i < 2; i++) {
      await user.keyboard('10');
      await screen.findAllByRole('option');
      await user.keyboard('{ArrowDown}{Enter}');
      expect(document.activeElement).toBe(search);
    }
    const remove = screen.getAllByRole('button', { name: /^supportCases\.removeSession: / });
    expect(remove).toHaveLength(2);
    if (remove[0] != null) await user.click(remove[0]);
    expect(document.activeElement).toBe(remove[1]);
    if (remove[1] != null) await user.click(remove[1]);
    expect(document.activeElement).toBe(search);
  });

  it.each(['/support-cases/new', '/support-cases/case_1'])(
    'lists the sessions after a successful Retry: %s',
    async (path) => {
      const user = userEvent.setup();
      open(path);
      if (path.endsWith('case_1')) {
        await user.click(await screen.findByRole('button', { name: 'supportCases.addSession' }));
      }
      const answer = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
      getMock.mockImplementation((url: string) =>
        url.startsWith('/v1/sessions?') ? Promise.reject(new Error('down')) : answer(url),
      );
      await user.type(screen.getByRole('combobox', { name: /session/i }), '10');
      const retry = await screen.findByRole('button', { name: 'common.retry' });
      getMock.mockImplementation((url: string) => answer(url));
      await user.click(retry);
      expect((await screen.findAllByRole('option')).length).toBeGreaterThan(0);
    },
  );

  it('removes a session with buttons that say so', async () => {
    const user = userEvent.setup();
    getMock.mockReset();
    open('/support-cases/case_1');
    const plain = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    cleanup();
    getMock.mockImplementation((url: string) =>
      url.startsWith('/v1/support-cases/case_1?')
        ? Promise.resolve({ ...CASE, sessions: SESSIONS })
        : url.endsWith('/payment')
          ? Promise.reject(new Error('no payment'))
          : plain(url),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/support-cases/case_1']}>
          <Routes>
            <Route path="/support-cases/:id" element={<SupportCaseDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const [row] = await screen.findAllByRole('button', { name: 'supportCases.removeSession' });
    if (row != null) await user.click(row);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'supportCases.removeSession' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.remove' })).toBeNull();
  });
});
