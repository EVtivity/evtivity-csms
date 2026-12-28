// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const { getMock, putMock } = vi.hoisted(() => ({ getMock: vi.fn(), putMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, put: putMock, post: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => null,
  useHasPermission: () => true,
  useHasCompanyWidePermission: () => true,
}));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => null }));
vi.mock('@/components/TemplateEditor', () => ({
  TemplateEditor: (props: { bodyText: string; onBodyTextChange: (v: string) => void }) => (
    <textarea
      aria-label="body"
      value={props.bodyText}
      onChange={(e) => {
        props.onBodyTextChange(e.target.value);
      }}
    />
  ),
}));

import { ApiError } from '@/lib/api';
import { EventSettingsLayout } from '../EventSettingsLayout';

afterEach(() => {
  cleanup();
  putMock.mockReset();
});

describe('a refused notification template', () => {
  it('shows the reason and saves the corrected text', async () => {
    getMock.mockResolvedValue({ subject: null, bodyHtml: 'Hello', isCustom: false });
    putMock.mockRejectedValueOnce(
      new ApiError(400, {
        error: 'Template is invalid',
        code: 'VALIDATION_ERROR',
        details: { bodyHtml: 'Parse error on line 1' },
      }),
    );
    putMock.mockResolvedValueOnce({});
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EventSettingsLayout
          sidebarTitle="Driver"
          emptyMessage="Pick one"
          sections={[{ title: 'Sessions', events: ['session.Receipt'] }]}
          channels={['sms']}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('session.Receipt'));
    const body = await screen.findByLabelText('body');
    const save = (): HTMLButtonElement =>
      screen.getByRole('button', { name: 'notifications.save' });
    fireEvent.change(body, { target: { value: 'FIN {{#if x' } });
    fireEvent.click(save());
    expect(await screen.findByText(/Parse error on line 1/)).toBeTruthy();
    expect(screen.getByText(/notifications\.templateBody/)).toBeTruthy();
    expect(save().disabled).toBe(false);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'notifications.resetToDefault' })
        .disabled,
    ).toBe(false);

    fireEvent.change(body, { target: { value: 'Fine' } });
    fireEvent.click(save());
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(2);
    });
    expect(putMock.mock.calls[1]?.[1]).toMatchObject({ bodyHtml: 'Fine' });
    // The old reason stayed on the page after a save that worked.
    expect(await screen.findByText('notifications.templateSaved')).toBeTruthy();
    expect(screen.queryByText(/Parse error on line 1/)).toBeNull();
  });
});
