// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn().mockResolvedValue({}), put: vi.fn(), post: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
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
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

import { ApiError } from '@/lib/api';
import { NotificationSettings } from '../NotificationSettings';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPage(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/settings?sub=smtp']}>
        <NotificationSettings
          settings={{
            'smtp.host': 'smtp.example.com',
            'smtp.port': 587,
            'smtp.username': 'mailer',
            'smtp.from': 'noreply@example.com',
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const sendTest = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /settings.testNotification/ }));
};
const refuse = (reason: string): void => {
  apiMock.post.mockRejectedValueOnce(new ApiError(500, { code: 'EMAIL_SEND_FAILED', reason }));
};

describe('result of the test email', () => {
  it('says why the email was not sent', async () => {
    refuse('login');
    renderPage();
    sendTest();
    expect(
      await screen.findByText('settings.testFailed settings.testEmailReason.login'),
    ).toBeTruthy();
  });

  it('stays general for a reason it does not know', async () => {
    refuse('other');
    renderPage();
    sendTest();
    expect(await screen.findByText('settings.testFailed')).toBeTruthy();
  });

  it('goes away when the settings are saved, because it tested the old ones', async () => {
    apiMock.post.mockResolvedValueOnce({ success: true });
    apiMock.put.mockResolvedValue({});
    renderPage();
    sendTest();
    expect(await screen.findByText('settings.testSuccess')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(screen.queryByText('settings.testSuccess')).toBeNull();
    });
    expect(screen.getByText('settings.smtpSaved')).toBeTruthy();
  });
});
