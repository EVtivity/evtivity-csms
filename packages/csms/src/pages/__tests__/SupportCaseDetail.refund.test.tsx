// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The support case refund needs support:write and payments:write, as its
// route does: the Refund button is hidden without either.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { perms, getMock, postMock } = vi.hoisted(() => ({
  postMock: vi.fn(),
  perms: new Set<string>(),
  getMock: vi.fn<(url: string) => Promise<unknown>>(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: (p: string) => perms.has(p) };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, post: postMock, patch: vi.fn() } };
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

import { ApiError } from '@/lib/api';
import { refundTries } from '@/components/payments/refund-tries';
import { ToastProvider } from '@/components/ui/toast';
import { SupportCaseDetail } from '../SupportCaseDetail';

const CASE = {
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
  messages: [],
  messageTotal: 0,
  attachments: [],
  sessions: [
    {
      id: 'ses_1',
      transactionId: 'TX-1',
      stationName: 'CS-1',
      driverName: null,
      status: 'completed',
    },
  ],
};

const PAYMENT = {
  id: 1,
  sessionId: 'ses_1',
  status: 'captured',
  capturedAmountCents: 1000,
  refundedAmountCents: 0,
  refundableCents: 1000,
  currency: 'USD',
};

beforeEach(() => {
  postMock.mockReset().mockResolvedValue({});
  perms.clear();
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/support-cases/case_1?page=1&limit=10') return Promise.resolve(CASE);
    if (url === '/v1/sessions/ses_1/payment') return Promise.resolve(PAYMENT);
    if (url.startsWith('/v1/users')) return Promise.resolve({ data: [] });
    if (url === '/v1/security/public') return Promise.resolve({ supportAiEnabled: false });
    return Promise.resolve({ configured: false, data: [] });
  });
});

afterEach(() => {
  cleanup();
  refundTries.clear();
});

function renderPage(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/support-cases/case_1']}>
          <Routes>
            <Route path="/support-cases/:id" element={<SupportCaseDetail />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return client;
}

describe('SupportCaseDetail refund', () => {
  it('offers a refund with support:write and payments:write', async () => {
    perms.add('support:write');
    perms.add('payments:write');
    renderPage();
    expect(await screen.findByText(/supportCases\.refundSession/)).toBeDefined();
  });

  it.each([
    ['succeeded', 'supportCases.refundIssued'],
    ['pending', 'supportCases.refundPending'],
  ])('says what became of a refund: %s', async (refundStatus, message) => {
    perms.add('support:write');
    perms.add('payments:write');
    postMock.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/refund') ? { refundStatus } : {}),
    );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /refundSession 10\.00 USD/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'supportCases.issueRefund' }));
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it('sends a refund whose answer was lost again as the same request', async () => {
    perms.add('support:write');
    perms.add('payments:write');
    const sent: unknown[] = [];
    postMock.mockImplementation((url: string, body: unknown) => {
      if (!url.endsWith('/refund')) return Promise.resolve({});
      sent.push(body);
      return sent.length === 1
        ? Promise.reject(new ApiError(0, { code: 'OFFLINE' }))
        : Promise.resolve({ refundStatus: 'succeeded' });
    });
    renderPage();
    const press = async (): Promise<void> => {
      fireEvent.click(await screen.findByRole('button', { name: /refundSession 10\.00 USD/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'supportCases.issueRefund' }));
    };
    await press();
    await waitFor(() => {
      expect(sent).toHaveLength(1);
      expect(
        screen.getByRole('button', { name: 'supportCases.issueRefund' }).hasAttribute('disabled'),
      ).toBe(false);
    });
    // Left for the list, and opened again.
    cleanup();
    renderPage();
    await press();
    expect(await screen.findByText('supportCases.refundIssued')).toBeTruthy();
    expect(sent[0]).toEqual({
      sessionId: 'ses_1',
      amountCents: 1000,
      requestId: expect.any(String) as unknown,
    });
    expect(sent[1]).toEqual(sent[0]);
  });

  it('hides the refund without payments:write', async () => {
    perms.add('support:write');
    renderPage();
    // The captured amount shows once the payment loaded; the refund would show with it.
    await screen.findByText(/USD/);
    expect(screen.queryByText(/supportCases\.refundSession/)).toBeNull();
  });

  // It offered captured minus refunded: too much while another refund was on its way.
  it('offers what the server says is left, and nothing while a capture is pending', async () => {
    perms.add('support:write');
    perms.add('payments:write');
    const reply = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    const pay = (over: object): void => {
      getMock.mockImplementation((url: string) =>
        url === '/v1/sessions/ses_1/payment'
          ? Promise.resolve({ ...PAYMENT, ...over })
          : reply(url),
      );
    };
    pay({ refundableCents: 400 });
    renderPage();
    expect(await screen.findByRole('button', { name: /refundSession 4\.00 USD/ })).toBeTruthy();
    cleanup();
    pay({ pendingOperation: 'capture' });
    renderPage();
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/sessions/ses_1/payment');
    });
    expect(screen.queryByRole('button', { name: /refundSession/ })).toBeNull();
  });

  const refundsSent = (): number =>
    postMock.mock.calls.filter(([url]) => String(url).endsWith('/refund')).length;

  /** From now on the case is read without its session. */
  function takeSessionOut(): void {
    const reply = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    getMock.mockImplementation((url: string) =>
      url === '/v1/support-cases/case_1?page=1&limit=10'
        ? Promise.resolve({ ...CASE, sessions: [] })
        : reply(url),
    );
  }

  it('says that the session left the case while the window was open, and offers no refund', async () => {
    perms.add('support:write');
    perms.add('payments:write');
    const client = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /refundSession 10\.00 USD/ }));
    await screen.findByRole('button', { name: 'supportCases.issueRefund' });
    expect(screen.queryByText('supportCases.refundSessionGone')).toBeNull();
    takeSessionOut();
    await client.invalidateQueries({ queryKey: ['support-cases'] });
    expect(await screen.findByText('supportCases.refundSessionGone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'supportCases.issueRefund' })).toBeNull();
    expect(document.querySelector('#support-case-refund-amount')).toBeNull();
    expect(refundsSent()).toBe(0);
  });

  it('says so too when only the refused refund tells the page', async () => {
    perms.add('support:write');
    perms.add('payments:write');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /refundSession 10\.00 USD/ }));
    takeSessionOut();
    postMock.mockRejectedValue(new ApiError(400, { code: 'SESSION_NOT_LINKED' }));
    fireEvent.click(await screen.findByRole('button', { name: 'supportCases.issueRefund' }));
    expect(await screen.findByText('supportCases.refundSessionGone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'supportCases.issueRefund' })).toBeNull();
  });

  it('says that the payment did not load instead of doing nothing', async () => {
    perms.add('support:write');
    perms.add('payments:write');
    const client = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /refundSession 10\.00 USD/ }));
    const confirm = await screen.findByRole('button', { name: 'supportCases.issueRefund' });
    const reply = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    getMock.mockImplementation((url: string) =>
      url === '/v1/sessions/ses_1/payment' ? Promise.reject(new Error('down')) : reply(url),
    );
    await client.resetQueries({ queryKey: ['session-payment', 'ses_1'] });
    await waitFor(() => {
      expect(screen.queryByText(/refundSession 10\.00 USD/)).toBeNull();
    });
    fireEvent.click(confirm);
    expect(await screen.findByText('common.loadError')).toBeTruthy();
    expect(refundsSent()).toBe(0);
  });
});
