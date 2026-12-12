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

/** Waits for the deletion status to enable Delete Account, then opens the dialog. */
async function openDelete(): Promise<void> {
  const button = screen.getByRole('button', { name: 'accountData.delete' });
  await waitFor(() => {
    expect(button.hasAttribute('disabled')).toBe(false);
  });
  fireEvent.click(button);
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
  endLocalSessionMock.mockReset();
  vi.unstubAllGlobals();
});

describe('AccountDataActions', () => {
  // The legal step drew the icon above the label: a bare svg in the pending label span is a block.
  it('draws Download My Data with the shared DownloadButton, icon and label in one row', () => {
    renderActions();
    const button = screen.getByRole('button', { name: 'accountData.download' });
    expect(button.className).toContain('relative');
    const icon = button.querySelector('svg');
    expect(icon?.getAttribute('class')).toContain('lucide-download');
    const row = icon?.parentElement;
    expect(row?.tagName).toBe('SPAN');
    expect(row?.className.split(' ')).toEqual(
      expect.arrayContaining(['flex', 'items-center', 'gap-2']),
    );
    expect(row?.textContent).toBe('accountData.download');
    // Full width on phones from the column, its own width from sm, like Delete Account.
    expect(button.parentElement?.className).toBe('flex flex-col sm:items-start');
  });

  // A cookie GET of the export is refused: the portal posts it with its CSRF token (case 712).
  it('posts the export with the session cookie and the CSRF token, saved as a JSON file', async () => {
    document.cookie = 'portal_csrf=csrf-test-token';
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
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': 'csrf-test-token' },
      },
    );
    document.cookie = 'portal_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it.each([
    'DRIVER_HAS_ACTIVE_SESSION',
    'DRIVER_HAS_OPEN_PAYMENT_HOLD',
    'DRIVER_HAS_UNPAID_BALANCE',
    'DRIVER_HAS_UNSETTLED_CHARGES',
  ])('disables Delete Account and shows why beside it with %s', async (blocker) => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: [blocker],
      prepaidBalance: null,
    });
    renderActions();
    // Read when the section renders, without opening the dialog.
    const inline = await screen.findByTestId('account-delete-blocked-inline');
    expect(inline.textContent).toContain(`accountData.blockers.${blocker}`);
    const button = screen.getByRole('button', { name: 'accountData.delete' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe('account-delete-blocked');
    fireEvent.click(button);
    expect(screen.queryByRole('button', { name: 'accountData.deleteConfirm' })).toBeNull();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps Delete Account disabled until the status is read', async () => {
    let answer: (v: unknown) => void = () => undefined;
    getMock.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderActions();
    const button = screen.getByRole('button', { name: 'accountData.delete' });
    expect(button.hasAttribute('disabled')).toBe(true);
    answer({ proofKinds: ['password'], codeMethod: null, blockers: [], prepaidBalance: null });
    await waitFor(() => {
      expect(button.hasAttribute('disabled')).toBe(false);
    });
  });

  it('enables Delete Account with no blocker', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: [],
      prepaidBalance: null,
    });
    renderActions();
    const button = screen.getByRole('button', { name: 'accountData.delete' });
    await waitFor(() => {
      expect(button.hasAttribute('disabled')).toBe(false);
    });
    expect(screen.queryByTestId('account-delete-blocked-inline')).toBeNull();
  });

  it('keeps Delete Account enabled with prepaid credit, a warning only', async () => {
    getMock.mockResolvedValue({
      proofKinds: ['password'],
      codeMethod: null,
      blockers: [],
      prepaidBalance: { cents: 1250, currency: 'EUR' },
    });
    renderActions();
    const button = screen.getByRole('button', { name: 'accountData.delete' });
    await waitFor(() => {
      expect(button.hasAttribute('disabled')).toBe(false);
    });
    expect(screen.queryByTestId('account-delete-blocked-inline')).toBeNull();
  });

  it('shows a blocker that appears after the section rendered in the dialog and sends nothing', async () => {
    getMock
      .mockResolvedValueOnce({ proofKinds: ['password'], codeMethod: null, blockers: [] })
      .mockResolvedValue({
        proofKinds: ['password'],
        codeMethod: null,
        blockers: ['DRIVER_HAS_UNSETTLED_CHARGES'],
      });
    renderActions();
    const button = screen.getByRole('button', { name: 'accountData.delete' });
    await waitFor(() => {
      expect(button.hasAttribute('disabled')).toBe(false);
    });
    fireEvent.click(button);
    expect(await screen.findByTestId('account-delete-blockers')).toBeTruthy();
    expect(screen.queryByTestId('factor-proof')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'accountData.deleteConfirm' }));
    expect(postMock).not.toHaveBeenCalled();
  });

  it('asks for the proof, deletes with it, ends the local session and opens sign-in', async () => {
    getMock.mockResolvedValue({ proofKinds: ['password'], codeMethod: null, blockers: [] });
    postMock.mockResolvedValue({ erasedAt: '2026-12-05T10:00:00.000Z' });
    renderActions();
    await openDelete();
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
    await openDelete();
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
    await openDelete();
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
    await openDelete();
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
    await openDelete();
    await screen.findByTestId('factor-proof');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/portal/driver/mfa/factor-proof', {
        kind: 'code',
        purpose: 'delete_account',
      });
    });
  });
});
