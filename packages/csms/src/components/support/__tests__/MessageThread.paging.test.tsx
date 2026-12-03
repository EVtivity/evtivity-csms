// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => true,
  useHasAllSiteAccess: () => true,
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: { get: vi.fn().mockResolvedValue({ enabled: false }), post: vi.fn() },
    postStream: vi.fn(),
  };
});

import { MessageThread } from '../MessageThread';

function message(id: number): Record<string, unknown> {
  return {
    id,
    senderType: 'driver',
    senderId: null,
    body: `message ${String(id)}`,
    isInternal: false,
    createdAt: '2026-12-01T10:00:00Z',
    attachments: [],
  };
}

function renderThread(page: number, totalPages: number, onPageChange = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MessageThread
          caseId="cas_1"
          messages={[message(21), message(22)] as never}
          messagePage={page}
          messageTotalPages={totalPages}
          onMessagePageChange={onPageChange}
          timezone="UTC"
          s3Configured={false}
          supportAiEnabled={false}
          onMessageSent={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onPageChange;
}

afterEach(() => {
  cleanup();
});

describe('MessageThread paging', () => {
  it('shows no page controls for a thread of one page', () => {
    renderThread(1, 1);
    expect(screen.getByText('message 22')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /common\.next/ })).toBeNull();
  });

  it('pages with the shared Prev and Next: Next asks for page 2', () => {
    const onPageChange = renderThread(1, 3);
    expect(screen.getByText('common.pageOf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});
