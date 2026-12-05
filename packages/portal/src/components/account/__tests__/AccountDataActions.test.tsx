// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock, endLocalSessionMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  endLocalSessionMock: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { endLocalSession: typeof endLocalSessionMock }) => unknown) =>
    selector({ endLocalSession: endLocalSessionMock }),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'amount' in opts ? `${key}:${String(opts['amount'])}` : key,
    i18n: { language: 'en' },
  }),
}));

import { ApiError } from '@/lib/api';
import { AccountDataActions } from '../AccountDataActions';

function renderActions(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/account/data']}>
        <Routes>
          <Route path="/account/data" element={<AccountDataActions />} />
          <Route path="/login" element={<p>sign-in page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
  endLocalSessionMock.mockReset();
  vi.unstubAllGlobals();
});

describe('AccountDataActions', () => {
  it('puts the download icon beside its label, not above it', () => {
    renderActions();
    const button = screen.getByRole('button', { name: 'accountData.download' });
    const row = button.querySelector('svg')?.parentElement;
    expect(row?.className).toContain('flex');
    expect(row?.textContent).toBe('accountData.download');
  });

  it('downloads the export with the session cookie as a JSON file', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response('{"format":"evtivity-driver-data"}', { status: 200 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.fn(() => 'blob:export');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.download' }));
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalled();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/portal\/driver\/account\/export$/),
      { credentials: 'include' },
    );
  });

  it('lists why the account cannot be deleted and sends nothing', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: ['DRIVER_HAS_UNPAID_BALANCE'],
    });
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    expect(await screen.findByText('accountData.blockers.DRIVER_HAS_UNPAID_BALANCE')).toBeTruthy();
    expect(screen.queryByTestId('factor-proof')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.deleteConfirm' }));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/portal/driver/account/deletion');
    });
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows unsettled charges as a blocker before the proof (PP-M1)', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: ['DRIVER_HAS_UNSETTLED_CHARGES'],
    });
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    expect(
      await screen.findByText('accountData.blockers.DRIVER_HAS_UNSETTLED_CHARGES'),
    ).toBeTruthy();
    expect(screen.queryByTestId('factor-proof')).toBeNull();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('asks for the proof, deletes with it, ends the local session and opens sign-in', async () => {
    getMock.mockResolvedValue({ proofKinds: ['password'], codeMethod: null, blockers: [] });
    postMock.mockResolvedValue({ erasedAt: '2026-12-05T10:00:00.000Z' });
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    await screen.findByTestId('factor-proof');

    fireEvent.click(screen.getByRole('button', { name: 'accountData.deleteConfirm' }));
    expect(await screen.findByText('factorProof.confirmFirst')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('profile.currentPassword'), {
      target: { value: 'TestPassword1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'accountData.deleteConfirm' }));
    expect(await screen.findByText('sign-in page')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith('/v1/portal/driver/account/delete', {
      proof: { kind: 'password', password: 'TestPassword1' },
    });
    expect(endLocalSessionMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the session and shows the refusal when the proof is wrong', async () => {
    getMock.mockResolvedValue({ proofKinds: ['password'], codeMethod: null, blockers: [] });
    postMock.mockRejectedValue(
      new ApiError(400, { error: 'Invalid password', code: 'INVALID_PASSWORD' }),
    );
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    await screen.findByTestId('factor-proof');
    fireEvent.change(screen.getByLabelText('profile.currentPassword'), {
      target: { value: 'Wrong1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'accountData.deleteConfirm' }));
    expect(await screen.findByText('Invalid password')).toBeTruthy();
    expect(endLocalSessionMock).not.toHaveBeenCalled();
    expect(screen.queryByText('sign-in page')).toBeNull();
  });

  it('warns before the proof that the prepaid credit is lost and not refunded (LA-L5)', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: [],
      prepaidBalance: { cents: 1250, currency: 'EUR' },
    });
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    const warning = await screen.findByTestId('account-delete-prepaid');
    expect(warning.textContent).toMatch(/^accountData\.prepaidBalanceLost:.*12[.,]50/);
    expect(warning.textContent).toContain('€');
    // The warning does not block: the proof is still asked.
    expect(screen.getByTestId('factor-proof')).toBeTruthy();
  });

  it('shows no prepaid warning without credit', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: [],
      prepaidBalance: { cents: 0, currency: 'EUR' },
    });
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    await screen.findByTestId('factor-proof');
    expect(screen.queryByTestId('account-delete-prepaid')).toBeNull();
  });

  it('prepares an emailed code for the account deletion, not for a factor change (LA-I6)', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['code'],
      codeMethod: 'email',
      blockers: [],
      prepaidBalance: null,
    });
    postMock.mockResolvedValue({ challengeId: 7 });
    renderActions();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.delete' }));
    await screen.findByTestId('factor-proof');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/portal/driver/mfa/factor-proof', {
        kind: 'code',
        purpose: 'delete_account',
      });
    });
  });
});
