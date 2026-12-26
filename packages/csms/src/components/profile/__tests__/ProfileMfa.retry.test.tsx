// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => null, useHasPermission: () => true }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { ApiError } from '@/lib/api';
import { ProfileMfa } from '../ProfileMfa';

// A wrong code during the two-factor setup: the setup goes on with the next code.

const CONFIRM = '/v1/users/me/mfa/confirm';
let confirmAnswers: Array<() => Promise<unknown>>;

beforeEach(() => {
  confirmAnswers = [];
  postMock.mockImplementation((path: string) => {
    if (path === '/v1/users/me/mfa/setup') return Promise.resolve({ challengeId: 7 });
    if (path === CONFIRM) return confirmAnswers.shift()?.();
    return Promise.resolve({});
  });
});
afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
});

const refuse = (code: string) => () =>
  Promise.reject(new ApiError(400, { error: 'refused', code }));

async function startSetup(kind: 'password' | 'totp', label: string): Promise<void> {
  getMock.mockResolvedValue({
    mfaEnabled: false,
    availableMethods: ['email'],
    factorProofKinds: [kind],
    passkeyCount: 0,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProfileMfa />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText(label), {
    target: { value: kind === 'totp' ? '111111' : 'secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'profile.mfaSetUp' }));
  await screen.findByLabelText('profile.mfaEnterCode');
}
function verify(code: string): void {
  fireEvent.change(screen.getByLabelText('profile.mfaEnterCode'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'profile.mfaVerify' }));
}
const confirms = (): Array<Record<string, unknown>> =>
  postMock.mock.calls.filter((c) => c[0] === CONFIRM).map((c) => c[1] as Record<string, unknown>);

describe('a wrong code during the two-factor setup', () => {
  it('sends the right code with the same password', async () => {
    confirmAnswers = [refuse('MFA_CODE_INVALID'), () => Promise.resolve({ recoveryCodes: [] })];
    await startSetup('password', 'profile.currentPassword');
    verify('000000');
    expect(await screen.findByText('profile.mfaVerifyFailed')).toBeTruthy();
    expect(screen.queryByLabelText('profile.currentPassword')).toBeNull();
    verify('123456');
    await waitFor(() => {
      expect(confirms()).toHaveLength(2);
    });
    expect(confirms()[1]).toMatchObject({
      code: '123456',
      proof: { kind: 'password', password: 'secret' },
    });
  });

  it('asks for the password again when the password was wrong', async () => {
    confirmAnswers = [refuse('INVALID_PASSWORD'), () => Promise.resolve({ recoveryCodes: [] })];
    await startSetup('password', 'profile.currentPassword');
    verify('123456');
    fireEvent.change(await screen.findByLabelText('profile.currentPassword'), {
      target: { value: 'right' },
    });
    verify('123456');
    await waitFor(() => {
      expect(confirms()).toHaveLength(2);
    });
    expect(confirms()[1]).toMatchObject({ proof: { kind: 'password', password: 'right' } });
  });

  it('asks for a fresh proof beside the code when the first one works only once', async () => {
    confirmAnswers = [refuse('MFA_CODE_INVALID'), () => Promise.resolve({ recoveryCodes: [] })];
    await startSetup('totp', 'factorProof.totpLabel');
    verify('000000');
    const again = await screen.findByLabelText('factorProof.totpLabel');
    // Nothing goes out without it, and the used proof is never sent twice.
    verify('123456');
    expect(confirms()).toHaveLength(1);
    fireEvent.change(again, { target: { value: '222222' } });
    verify('123456');
    await waitFor(() => {
      expect(confirms()).toHaveLength(2);
    });
    expect(confirms()[1]).toMatchObject({
      code: '123456',
      proof: { kind: 'totp', code: '222222' },
    });
  });
});
