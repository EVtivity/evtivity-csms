// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, uploadMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  getMock: vi.fn(),
  postMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => true,
  useHasAllSiteAccess: () => true,
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, post: postMock }, postStream: vi.fn() };
});

vi.mock('@evtivity/lib/storage-upload', () => ({ sendStorageUpload: uploadMock }));

import { ApiError } from '@/lib/api';
import { MessageThread } from '../MessageThread';

function renderThread(
  s3Configured: boolean | undefined,
  onMessageSent = vi.fn(),
  messages: React.ComponentProps<typeof MessageThread>['messages'] = [],
): void {
  getMock.mockResolvedValue({ enabled: false });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MessageThread
          caseId="case-1"
          messagePage={1}
          messageTotalPages={1}
          onMessagePageChange={vi.fn()}
          messages={messages}
          timezone="UTC"
          s3Configured={s3Configured}
          supportAiEnabled={false}
          onMessageSent={onMessageSent}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('the size of a file in a message', () => {
  it('is named in bytes below one KB, never as 0 KB', () => {
    const file = { messageId: 1, contentType: 'text/plain', createdAt: '2026-12-29T09:00:00Z' };
    renderThread(true, vi.fn(), [
      {
        id: 1,
        senderType: 'driver',
        senderId: null,
        body: 'Here are the files.',
        isInternal: false,
        createdAt: '2026-12-29T09:00:00Z',
        attachments: [
          { ...file, id: 1, fileName: 'charger.log', fileSize: 144 },
          { ...file, id: 2, fileName: 'photo.png', fileSize: 1536 },
        ],
      },
    ]);
    expect(screen.getByText('(144 B)')).toBeTruthy();
    expect(screen.getByText('(1.5 KB)')).toBeTruthy();
  });
});

describe('MessageThread attachments without file storage', () => {
  it('keeps the attach button enabled and opens the storage dialog instead of the file chooser', () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click');
    renderThread(false);
    const attach = screen.getByTestId('support-attach');
    expect((attach as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(attach);
    expect(screen.getByRole('dialog', { name: 'storageUnavailable.title' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'storageUnavailable.openSettings' })).toBeTruthy();
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('opens the file chooser while file storage is set up', () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    renderThread(true);
    fireEvent.click(screen.getByTestId('support-attach'));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the storage dialog when an upload answers STORAGE_NOT_CONFIGURED', async () => {
    postMock.mockImplementation((path: string) =>
      path === '/v1/support-cases/case-1/messages'
        ? Promise.resolve({ id: 7 })
        : Promise.reject(
            new ApiError(400, { error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' }),
          ),
    );
    const onMessageSent = vi.fn();
    renderThread(true, onMessageSent);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'log.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'See the log' } });
    fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement);
    expect(await screen.findByRole('dialog', { name: 'storageUnavailable.title' })).toBeTruthy();
    // Nothing was sent: the text and the file stay in the form.
    expect(onMessageSent).not.toHaveBeenCalled();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect((screen.getAllByRole('textbox', { hidden: true })[0] as HTMLTextAreaElement).value).toBe(
      'See the log',
    );
  });
});

describe('MessageThread files and text in one step', () => {
  const UPLOAD = '/v1/support-cases/case-1/attachments/upload-url';
  const MESSAGES = '/v1/support-cases/case-1/messages';
  const choose = (...names: string[]): void => {
    const files = names.map((name) => new File(['x'], name, { type: 'text/plain' }));
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files },
    });
  };
  const send = (text: string): void => {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
    fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement);
  };
  const bodies = (path: string): Record<string, unknown>[] =>
    postMock.mock.calls
      .filter((call) => call[0] === path)
      .map((call) => call[1] as Record<string, unknown>);

  beforeEach(() => {
    uploadMock.mockResolvedValue({ ok: true });
  });

  it('uploads every file first and names them in the one message', async () => {
    postMock.mockImplementation((path: string, body: { fileName?: string }) =>
      Promise.resolve(path === UPLOAD ? { s3Key: `key-${body.fileName ?? ''}` } : { id: 7 }),
    );
    const onMessageSent = vi.fn();
    renderThread(true, onMessageSent);
    choose('a.txt', 'b.log');
    send('Two files');
    await waitFor(() => {
      expect(onMessageSent).toHaveBeenCalled();
    });
    const [message] = bodies(MESSAGES);
    expect(message).toMatchObject({ body: 'Two files', attachments: ['key-a.txt', 'key-b.log'] });
    expect(bodies(UPLOAD).map((b) => b['sendId'])).toEqual([
      message?.['sendId'],
      message?.['sendId'],
    ]);
  });

  it('sends nothing when a file is refused, and keeps the form', async () => {
    postMock.mockRejectedValue(new ApiError(400, { code: 'AI_ATTACHMENT_TOO_LARGE' }));
    const onMessageSent = vi.fn();
    renderThread(true, onMessageSent);
    choose('big.txt');
    send('With a file');
    expect(await screen.findByText('supportCases.fileRefused')).toBeTruthy();
    expect(bodies(MESSAGES)).toEqual([]);
    expect(onMessageSent).not.toHaveBeenCalled();
    expect(screen.getByText('big.txt')).toBeTruthy();
  });

  it('says that the driver reads a reply, not an internal note', () => {
    renderThread(true);
    expect(screen.getByText('supportCases.driverSeesText')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByText('supportCases.driverSeesText')).toBeNull();
  });

  it('says that only the first part of a text file above 2 MB is stored', () => {
    renderThread(true);
    const sized = (name: string, type: string, size: number): File => {
      const file = new File(['x'], name, { type });
      Object.defineProperty(file, 'size', { value: size });
      return file;
    };
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const limit = 2 * 1024 * 1024;
    fireEvent.change(input, { target: { files: [sized('exact.txt', 'text/plain', limit)] } });
    fireEvent.change(input, { target: { files: [sized('p.png', 'image/png', limit + 1)] } });
    expect(screen.queryByText('supportCases.textShortened')).toBeNull();
    fireEvent.change(input, { target: { files: [sized('long.log', 'text/plain', limit + 1)] } });
    expect(screen.getAllByText('supportCases.textShortened')).toHaveLength(1);
  });

  it('does not add a file of another type', () => {
    renderThread(true);
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['x'], 'drawing.svg', { type: 'image/svg+xml' })] },
    });
    expect(screen.getByText('supportCases.fileNotAdded')).toBeTruthy();
    expect(screen.queryByText('drawing.svg')).toBeNull();
  });

  it('repeats a Send under the same id, and an edited one under a new id', async () => {
    postMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    postMock.mockResolvedValue({ id: 7 });
    renderThread(true);
    send('Hello');
    await waitFor(() => {
      expect(bodies(MESSAGES)).toHaveLength(1);
    });
    await screen.findByText('supportCases.sendFailed');
    send('Hello');
    await waitFor(() => {
      expect(bodies(MESSAGES)).toHaveLength(2);
    });
    await screen.findByText('supportCases.sendFailed');
    send('Hello, edited');
    await waitFor(() => {
      expect(bodies(MESSAGES)).toHaveLength(3);
    });
    const [first, second, third] = bodies(MESSAGES).map((b) => b['sendId']);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('drops the files of an internal note when it becomes a reply to the driver', () => {
    renderThread(true);
    fireEvent.click(screen.getByRole('checkbox'));
    choose('secret.txt');
    expect(screen.getByText('secret.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByText('secret.txt')).toBeNull();
    expect(screen.getByText('supportCases.noteFilesRemoved')).toBeTruthy();
  });
});
