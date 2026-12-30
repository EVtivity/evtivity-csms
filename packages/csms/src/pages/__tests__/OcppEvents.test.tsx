// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { access, getMock } = vi.hoisted(() => {
  const granted: Record<string, boolean> = {
    'notifications:write': true,
    'settings.system:write': true,
  };
  return { access: granted, getMock: vi.fn() };
});

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/language-select', () => ({ LanguageSelect: (): null => null }));
vi.mock('@/lib/auth', () => ({
  useHasCompanyWidePermission: (permission: string) => access[permission] === true,
}));
vi.mock('@/lib/api', () => ({
  api: { get: getMock, put: vi.fn(), delete: vi.fn(), post: vi.fn() },
}));

import { OcppEvents } from '../OcppEvents';
import { OCPP_COMMON_EVENTS } from '@/lib/template-variables';

const eventType = OCPP_COMMON_EVENTS[0] ?? '';

beforeEach(() => {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/ocpp-event-settings') {
      return Promise.resolve(
        [
          ['email', 'ops@example.com'],
          ['webhook', 'hook.example.com'],
        ].map(([channel, recipient], id) => ({
          id,
          eventType,
          recipient,
          channel,
          templateHtml: null,
          language: 'en',
        })),
      );
    }
    return Promise.resolve({ subject: 'Station', bodyHtml: '<p>Hello</p>', isCustomized: false });
  });
});

afterEach(() => {
  cleanup();
  access['notifications:write'] = true;
});

async function openEvent(): Promise<void> {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <OcppEvents />
    </QueryClientProvider>,
  );
  fireEvent.click((await screen.findAllByText(eventType))[0] as HTMLElement);
  await screen.findByDisplayValue('Station');
}

const isOff = (element: HTMLElement): boolean => (element as HTMLInputElement).disabled;

/** Whether each field that a save would send can be changed, of the email and of the web call. */
async function fieldsOff(): Promise<Record<string, boolean>> {
  await openEvent();
  const off: Record<string, boolean> = {
    recipient: isOff(await screen.findByDisplayValue('ops@example.com')),
    subject: isOff(screen.getByDisplayValue('Station')),
    body: document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'false',
    variable: isOff(screen.getAllByRole('button', { name: /^\{\{/ })[0] as HTMLElement),
  };
  fireEvent.click(screen.getByText('Webhook'));
  off['webhook'] = isOff(await screen.findByDisplayValue('hook.example.com'));
  await waitFor(() => {
    expect(document.querySelector('textarea#tpl-body')).not.toBeNull();
  });
  off['webhookBody'] = isOff(document.querySelector('textarea#tpl-body') as HTMLElement);
  return off;
}

describe('OcppEvents', () => {
  it.each([
    ['locks every field for a person who may only read', false, true],
    ['leaves every field open for a person who may write', true, false],
  ])('%s', async (_title, canWrite, off) => {
    access['notifications:write'] = canWrite;
    expect(await fieldsOff()).toEqual({
      recipient: off,
      subject: off,
      body: off,
      variable: off,
      webhook: off,
      webhookBody: off,
    });
  });

  it('still shows a reader the other channel and the preview', async () => {
    access['notifications:write'] = false;
    await openEvent();
    expect(isOff(screen.getByRole('button', { name: 'notifications.preview' }))).toBe(false);
    expect(screen.queryByRole('button', { name: 'notifications.save' })).toBeNull();
  });
});
