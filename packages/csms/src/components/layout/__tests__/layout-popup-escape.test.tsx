// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => false };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import harbor from '../designer/__tests__/fixtures/harbor-point.json';
import { SessionLayoutPopup } from '../SessionLayoutPopup';
import { StationLayoutPopup } from '../StationLayoutPopup';
import type { LayoutSession, LayoutStation } from '../StationCard';

const station = (harbor.layout as unknown as LayoutStation[])[0];
if (station == null) throw new Error('the fixture has no station');
const session: LayoutSession = {
  id: 'ses_1',
  startedAt: '2026-12-01T10:00:00.000Z',
  energyDeliveredWh: 1000,
  currentCostCents: 100,
  currency: 'USD',
  driver: null,
};

/** Presses Escape when the window is in the page, before the browser paints it. */
function EarlyEscape({ children }: { children: ReactNode }): ReactNode {
  useLayoutEffect(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  }, []);
  return children;
}

afterEach(cleanup);

it.each([
  ['station', (onClose: () => void) => <StationLayoutPopup station={station} onClose={onClose} />],
  [
    'session',
    (onClose: () => void) => (
      <SessionLayoutPopup
        session={session}
        stationLabel="CS-1"
        stationId="sta_1"
        onClose={onClose}
      />
    ),
  ],
])('the %s window closes on an Escape before its first paint', (_name, popup) => {
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EarlyEscape>{popup(onClose)}</EarlyEscape>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});
