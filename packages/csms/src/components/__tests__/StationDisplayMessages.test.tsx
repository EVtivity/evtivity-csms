// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, deleteMock, postMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  deleteMock: vi.fn(),
  postMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, delete: deleteMock, post: postMock },
}));

vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));

import { ApiError } from '@/lib/api';
import { StationDisplayMessages } from '../StationDisplayMessages';

const MESSAGE = {
  id: 7,
  stationId: 'sta_1',
  ocppMessageId: 3,
  priority: 'NormalCycle',
  status: 'accepted',
  state: null,
  format: 'UTF8',
  language: null,
  content: 'Welcome',
  startDateTime: null,
  endDateTime: null,
  transactionId: null,
  evseId: null,
  createdAt: '2026-10-01T10:00:00.000Z',
};

function renderMessages(isOnline: boolean, ocppProtocol: string | null = null): void {
  getMock.mockResolvedValue({ data: [MESSAGE], total: 1 });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <StationDisplayMessages
          stationId="sta_1"
          isOnline={isOnline}
          timezone="UTC"
          ocppProtocol={ocppProtocol}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function clearMessage(): Promise<void> {
  // The message list renders after its query resolves; a full parallel run can
  // take longer than the 1 s findBy default (failed once under load, v0.1.45).
  fireEvent.click(
    await screen.findByRole('button', { name: /^stations\.clearMessage: / }, { timeout: 5000 }),
  );
  const dialog = screen.getByRole('dialog', { name: 'stations.clearMessage' });
  const confirm = Array.from(dialog.querySelectorAll('button')).find(
    (b) => b.textContent === 'stations.clearMessage',
  );
  if (confirm == null) throw new Error('confirm button not found');
  fireEvent.click(confirm);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationDisplayMessages sort', () => {
  it('requests the messages sorted by the clicked column', async () => {
    renderMessages(true);
    fireEvent.click(await screen.findByTestId('sort-priority'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/v1/stations/sta_1/display-messages?page=1&limit=10&sort=priority&order=asc',
      );
    });
  });
});

describe('StationDisplayMessages for an OCPP 2.0.1 station', () => {
  async function openForm(protocol: string): Promise<void> {
    renderMessages(true, protocol);
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sendMessage' }));
  }

  function option(selectId: string, value: string): HTMLOptionElement | null {
    return document.querySelector(`#${selectId} option[value="${value}"]`);
  }

  it('disables QR codes and the 2.1-only states', async () => {
    await openForm('ocpp2.0.1');

    expect(option('display-msg-format', 'QRCODE')?.disabled).toBe(true);
    expect(option('display-msg-format', 'QRCODE')?.title).toBe('stations.notAvailableOcpp201');
    expect(option('display-msg-state', 'Suspended')?.disabled).toBe(true);
    expect(option('display-msg-state', 'Discharging')?.disabled).toBe(true);
    expect(option('display-msg-state', 'Charging')?.disabled).toBe(false);
  });

  it('refuses a message longer than 512 characters before sending', async () => {
    await openForm('ocpp2.0.1');
    fireEvent.change(document.getElementById('msg-content') as HTMLElement, {
      target: { value: 'x'.repeat(513) },
    });
    const dialog = screen.getByRole('dialog', { name: 'stations.sendMessage' });
    const send = Array.from(dialog.querySelectorAll('button[type="submit"]'))[0];
    if (send == null) throw new Error('send button not found');
    fireEvent.click(send);

    expect(await screen.findByText('validation.maxLength')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('sends the start picked with the shared date and time picker', async () => {
    postMock.mockResolvedValue({ status: 'Accepted' });
    await openForm('ocpp2.1');
    fireEvent.change(document.getElementById('msg-content') as HTMLElement, {
      target: { value: 'Hello' },
    });
    const date = document.getElementById('msg-time-from') as HTMLInputElement;
    expect(date.type).toBe('text');
    fireEvent.change(date, { target: { value: '2030-05-06' } });
    const group = within(screen.getByRole('dialog', { name: 'stations.sendMessage' }));
    fireEvent.change(
      group.getByRole('combobox', { name: 'stations.messageStartTime common.hour' }),
      {
        target: { value: '14' },
      },
    );
    fireEvent.change(
      group.getByRole('combobox', { name: 'stations.messageStartTime common.minute' }),
      {
        target: { value: '30' },
      },
    );
    const dialog = screen.getByRole('dialog', { name: 'stations.sendMessage' });
    const send = Array.from(dialog.querySelectorAll('button[type="submit"]'))[0];
    if (send == null) throw new Error('send button not found');
    fireEvent.click(send);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ startDateTime: '2030-05-06T14:30:00.000Z' }),
      );
    });
  });

  it('opens empty after Cancel', async () => {
    await openForm('ocpp2.1');
    const content = (): HTMLTextAreaElement =>
      document.getElementById('msg-content') as HTMLTextAreaElement;
    fireEvent.change(content(), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'stations.sendMessage' }));
    expect(content().value).toBe('');
  });

  it('shows at its field that the transaction does not run at the station', async () => {
    postMock.mockRejectedValue(new ApiError(400, { code: 'MESSAGE_TRANSACTION_NOT_RUNNING' }));
    await openForm('ocpp2.1');
    fireEvent.change(document.getElementById('msg-content') as HTMLElement, {
      target: { value: 'Hello' },
    });
    const field = document.getElementById('msg-transaction-id') as HTMLElement;
    fireEvent.change(field, { target: { value: 'nope' } });
    const dialog = screen.getByRole('dialog', { name: 'stations.sendMessage' });
    fireEvent.click(dialog.querySelector('button[type="submit"]') as HTMLElement);
    await waitFor(() => {
      expect(field.getAttribute('aria-invalid')).toBe('true');
    });
    expect(toastMock).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'nope2' } });
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('refuses an end that is not after the start', async () => {
    await openForm('ocpp2.1');
    fireEvent.change(document.getElementById('msg-content') as HTMLElement, {
      target: { value: 'Hello' },
    });
    fireEvent.change(document.getElementById('msg-time-from') as HTMLElement, {
      target: { value: '2030-05-06' },
    });
    fireEvent.change(document.getElementById('msg-time-to') as HTMLElement, {
      target: { value: '2030-05-05' },
    });
    expect(screen.getByText('validation.endAfterStart')).toBeTruthy();
    const dialog = screen.getByRole('dialog', { name: 'stations.sendMessage' });
    const send = Array.from(dialog.querySelectorAll('button[type="submit"]'))[0];
    if (send == null) throw new Error('send button not found');
    fireEvent.click(send);
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps every option for an OCPP 2.1 station', async () => {
    await openForm('ocpp2.1');

    expect(option('display-msg-format', 'QRCODE')?.disabled).toBe(false);
    expect(option('display-msg-state', 'Discharging')?.disabled).toBe(false);
  });
});

describe('StationDisplayMessages', () => {
  it('queues a clear for an offline station and says so', async () => {
    deleteMock.mockResolvedValue({ status: 'queued', code: 'COMMAND_QUEUED' });
    renderMessages(false);

    await clearMessage();

    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/v1/stations/sta_1/display-messages/7');
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'stations.messageCommandQueued',
        variant: 'warning',
      });
    });
  });

  it('shows no queued notice when the station cleared the message', async () => {
    deleteMock.mockResolvedValue({ status: 'cleared' });
    renderMessages(true);

    await clearMessage();

    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalled();
    });
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('shows the translated error when the clear fails', async () => {
    deleteMock.mockRejectedValue(
      new ApiError(502, { error: 'Connection lost', code: 'MESSAGE_CLEAR_FAILED' }),
    );
    renderMessages(true);

    await clearMessage();

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'Connection lost',
        variant: 'destructive',
      });
    });
  });
});

describe('StationDisplayMessages refusals', () => {
  it('says that the station did not answer a refresh', async () => {
    renderMessages(true);
    postMock.mockRejectedValue(new ApiError(504, { error: 'x', code: 'MESSAGE_TIMEOUT' }));
    fireEvent.click(await screen.findByRole('button', { name: 'stations.refreshMessages' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'errors.COMMAND_TIMEOUT',
        variant: 'destructive',
      });
    });
  });

  it.each(['-1', '1.5'])('refuses the EVSE ID %s at its field', async (evseId) => {
    renderMessages(true);
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sendMessage' }));
    const field = screen.getByLabelText<HTMLInputElement>('stations.messageEvseId');
    fireEvent.change(field, { target: { value: evseId } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(document.getElementById('msg-evse-id-error')?.textContent).toBeTruthy();
    });
    expect(postMock).not.toHaveBeenCalled();
  });
});
