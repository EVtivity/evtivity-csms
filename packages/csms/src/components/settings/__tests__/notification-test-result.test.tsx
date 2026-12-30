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

function renderPage(sub = 'smtp'): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/settings?sub=${sub}`]}>
        <NotificationSettings
          settings={{
            'smtp.host': 'smtp.example.com',
            'smtp.port': 587,
            'smtp.username': 'mailer',
            'smtp.from': 'noreply@example.com',
            'twilio.accountSid': 'AC1',
            'twilio.fromNumber': '+12015550111',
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

describe('result of the test SMS', () => {
  it('says what Twilio said', async () => {
    apiMock.post.mockRejectedValueOnce(
      new ApiError(500, { code: 'SMS_SEND_FAILED', error: 'Invalid To number' }),
    );
    renderPage('twilio');
    fireEvent.change(screen.getByLabelText('settings.testRecipientLabel'), {
      target: { value: '+12015550134' },
    });
    sendTest();
    expect(await screen.findByText(/Invalid To number/)).toBeTruthy();
  });
});

describe('email layout without the text of the email', () => {
  it('is refused at its field and not saved', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(400, { code: 'EMAIL_LAYOUT_CONTENT_MISSING', error: 'no content' }),
    );
    renderPage('emailLayout');
    const field = await screen.findByLabelText('HTML Template');
    fireEvent.change(field, { target: { value: '<h1>Hi</h1>' } });
    expect(await screen.findByText('errors.EMAIL_LAYOUT_CONTENT_MISSING')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('is named at the field when only the save refused it', async () => {
    apiMock.post.mockResolvedValue({ html: '<p>ok</p>' });
    apiMock.put.mockRejectedValue(
      new ApiError(400, { code: 'EMAIL_LAYOUT_CONTENT_MISSING', error: 'no content' }),
    );
    renderPage('emailLayout');
    fireEvent.change(await screen.findByLabelText('HTML Template'), {
      target: { value: '<h1>Hi</h1>' },
    });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    expect(await screen.findAllByText('errors.EMAIL_LAYOUT_CONTENT_MISSING')).toHaveLength(1);
  });
});
