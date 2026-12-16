// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { get: getMock, post: vi.fn() } }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/timezone', () => ({ useDriverTimezone: () => 'UTC' }));

import { SupportCases } from '../SupportCases';

/** The list page size the test DOM reads: the default 10. */
const SUPPORT_CASES_PAGE_SIZE = 10;

function supportCase(n: number) {
  return {
    id: `case-${String(n)}`,
    caseNumber: `SC-${String(n)}`,
    subject: `Subject ${String(n)}`,
    status: 'open',
    category: 'charging_failure',
    priority: 'medium',
    createdAt: '2026-10-11T10:00:00Z',
    updatedAt: '2026-10-11T10:00:00Z',
  };
}

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SupportCases />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SupportCases paging', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
  });

  it('asks for page 1 and Next asks for page 2', async () => {
    getMock.mockResolvedValue({
      data: Array.from({ length: SUPPORT_CASES_PAGE_SIZE }, (_, i) => supportCase(i + 1)),
      total: SUPPORT_CASES_PAGE_SIZE + 3,
    });
    renderPage();
    expect(await screen.findByText('Subject 1')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith(
      `/v1/portal/support-cases?page=1&limit=${String(SUPPORT_CASES_PAGE_SIZE)}`,
    );
    fireEvent.click(screen.getByText('common.next'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        `/v1/portal/support-cases?page=2&limit=${String(SUPPORT_CASES_PAGE_SIZE)}`,
      );
    });
  });

  it('shows no pager for one page', async () => {
    getMock.mockResolvedValue({ data: [supportCase(1)], total: 1 });
    renderPage();
    expect(await screen.findByText('Subject 1')).toBeTruthy();
    expect(screen.queryByText('common.next')).toBeNull();
  });
});
