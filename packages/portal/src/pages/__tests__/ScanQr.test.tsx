// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  read: vi.fn<(data: string) => void>(),
  stop: vi.fn(),
  get: vi.fn(),
}));
vi.mock('qr-scanner', () => ({
  default: class {
    constructor(_video: unknown, onRead: (result: { data: string }) => void) {
      h.read.mockImplementation((data) => {
        onRead({ data });
      });
    }
    start = () => Promise.resolve();
    stop = h.stop;
    destroy = () => undefined;
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get },
}));

import { ApiError } from '@/lib/api';
import { ScanQr } from '../ScanQr';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('isSecureContext', true);
  render(
    <MemoryRouter initialEntries={['/scan']}>
      <Routes>
        <Route path="/scan" element={<ScanQr />} />
        <Route path="/start/:stationId" element={<p>charger page</p>} />
      </Routes>
    </MemoryRouter>,
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function read(data: string): void {
  act(() => {
    h.read(data);
  });
}

describe('a code the camera reads', () => {
  it.each([
    ['of a shop', 'https://shop.example.com/menu/today'],
    ['of a charger that does not exist here', 'https://portal.example.com/charge/NOPE/1'],
  ])('%s says so and goes on scanning', async (_, data) => {
    h.get.mockRejectedValue(new ApiError(404, null));
    for (let i = 0; i < 3; i++) read(data);
    expect(await screen.findByText('scanQr.notACharger')).toBeTruthy();
    expect(h.get.mock.calls.length).toBeLessThanOrEqual(1);
    expect(h.stop).not.toHaveBeenCalled();
    h.get.mockResolvedValue({});
    read('https://portal.example.com/charge/CS-1/1');
    expect(await screen.findByText('charger page')).toBeTruthy();
  });

  it('opens the charger when the check itself fails: its page can try again', async () => {
    h.get.mockRejectedValue(new TypeError('Failed to fetch'));
    read('https://portal.example.com/charge/CS-1/1');
    await waitFor(() => {
      expect(screen.getByText('charger page')).toBeTruthy();
    });
  });
});
