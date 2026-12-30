// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock, patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-report-types', async (original) => ({
  ...(await original<typeof import('@/hooks/use-report-types')>()),
  useReportTypes: () => ({ all: [], offered: [], schedulable: [], isError: false }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { SchedulesTab } from '../SchedulesTab';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SchedulesTab Run Now', () => {
  it.each([
    [null, true, 'reports.runNowEmailed'],
    ['no_mail_server', false, 'reports.notEmailed.noMailServer'],
    ['no_recipients', false, 'reports.notEmailed.noRecipients'],
    ['creator_inactive', false, 'reports.notEmailed.creatorGone'],
    ['creator_lost_sites', false, 'reports.notEmailed.creatorRights'],
  ])('says who gets the email for %s', async (notEmailed, emailed, description) => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/report-schedules')
          ? {
              data: [
                {
                  id: 7,
                  name: 'Weekly',
                  reportType: 'sessions',
                  format: 'csv',
                  frequency: 'weekly',
                  reportPeriod: 'custom',
                  recipientEmails: ['a@example.com'],
                  isEnabled: true,
                  createdAt: '2026-01-01T00:00:00.000Z',
                },
              ],
              total: 1,
            }
          : { data: [], total: 0 },
      ),
    );
    postMock.mockResolvedValue({ id: 'rpt_1', status: 'pending', emailed, notEmailed });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <SchedulesTab />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // A long email address stays in its column.
    const emails = await screen.findByText('a@example.com');
    expect(emails.parentElement?.className).toBe('min-w-0 wrap-anywhere');
    fireEvent.click(await screen.findByRole('button', { name: 'reports.runNow' }));
    // The button spins for at least a second.
    await waitFor(
      () => {
        expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ description }));
      },
      { timeout: 4000 },
    );
  });
});
