// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { get } = vi.hoisted(() => {
  // jsdom has no matchMedia; the theme store reads it on import.
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { get: vi.fn() };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: { replace?: Record<string, string> }) =>
      o?.replace?.['reason'] != null ? `${key}: ${o.replace['reason']}` : `text of ${key}`,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

import { getQueryKeysForEvent } from '@/hooks/event-query-keys';
import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';
import { CommandResult } from '../CommandResult';

beforeEach(signInReadEverything);
afterEach(() => {
  cleanup();
  signOutTestViewer();
});

const accepted = {
  status: 'accepted',
  stationId: 'CS-1',
  action: 'RequestStartTransaction',
  response: { status: 'Accepted' },
  start: { idToken: 'card1', requestedAt: '2026-12-25T10:00:00.000Z' },
};

describe('a start the station accepted before it authorized the RFID card', () => {
  it('shows the refusal once the Authorize Log has it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    get.mockResolvedValue({ data: [] });
    render(
      <QueryClientProvider client={client}>
        <CommandResult result={accepted} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('text of commands.result.startAccepted')).toBeTruthy();
    await waitFor(() => {
      expect(String(get.mock.calls[0]?.[0])).toContain('stationId=CS-1&idToken=card1&from=2026');
    });
    expect(screen.queryByText(/startRefused/)).toBeNull();
    // The event of the decision reloads the queries of the Authorize Log.
    get.mockResolvedValue({
      data: [{ idToken: 'CARD1', outcome: 'no_credit', reason: 'account_credit_limit' }],
    });
    for (const queryKey of getQueryKeysForEvent({ eventType: 'authorize.attempt' } as never)) {
      await client.invalidateQueries({ queryKey });
    }
    expect(
      await screen.findByText(
        'commands.result.startRefused: text of tokens.reasons.account_credit_limit',
      ),
    ).toBeTruthy();
  });
});
