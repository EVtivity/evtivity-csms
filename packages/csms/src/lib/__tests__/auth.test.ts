// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const { mockGet, mockPost, mockPatch, mockLoadLanguage, mockApplyTheme, mockClearDesigner } =
  vi.hoisted(() => ({
    mockClearDesigner: vi.fn(() => Promise.resolve()),
    mockGet: vi.fn(),
    mockPost: vi.fn(),
    mockPatch: vi.fn(),
    mockLoadLanguage: vi.fn(() => Promise.resolve()),
    mockApplyTheme: vi.fn(),
  }));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: { get: mockGet, post: mockPost, patch: mockPatch },
}));
vi.mock('../../i18n', () => ({ loadLanguage: mockLoadLanguage }));
vi.mock('../../components/layout/designer/designer-browser-data', () => ({
  clearDesignerBrowserData: mockClearDesigner,
}));
vi.mock('../theme', () => ({
  applyTheme: mockApplyTheme,
  applyUiTheme: vi.fn(),
  adoptUiTheme: (value: unknown) => value ?? 'default',
  resolveInitialTheme: () => 'light',
  resolveInitialUiTheme: () => 'default',
  writeStored: (key: string, value: string) => {
    localStorage.setItem(key, value);
  },
}));

import {
  useAuth,
  hasPermissionCheck,
  useHasPermission,
  useHasAnyPermission,
  useHasAllSiteAccess,
  useHasCompanyWidePermission,
  MustResetPasswordError,
} from '../auth';
import { ApiError } from '../api';
import { printPdf } from '../print-pdf';
import { queryClient } from '../query';
import { refundTries } from '../../components/payments/refund-tries';
import { useAiPanelStore } from '../../components/ai/use-ai-panel-store';
import { useAiUsageNotices } from '../../components/ai/usage/usage-notices';

const user = {
  id: 'u1',
  email: 'a@b.c',
  firstName: 'Ada',
  lastName: 'Lovelace',
  language: 'de',
  timezone: 'Europe/Berlin',
  themePreference: 'dark' as const,
};

function resetStore(): void {
  useAuth.setState({
    user: null,
    role: null,
    permissions: [],
    hasAllSiteAccess: false,
    theme: 'light',
    isAuthenticated: false,
    signedOut: false,
    isHydrating: true,
    apiDown: false,
    mfaPending: null,
  });
}

describe('hasPermissionCheck', () => {
  it('grants an exact permission', () => {
    expect(hasPermissionCheck(['stations:read'], 'stations:read')).toBe(true);
  });

  it('lets write imply read for the same resource', () => {
    expect(hasPermissionCheck(['stations:write'], 'stations:read')).toBe(true);
  });

  it('does not let read imply write', () => {
    expect(hasPermissionCheck(['stations:read'], 'stations:write')).toBe(false);
  });

  it('does not let write on another resource imply read', () => {
    expect(hasPermissionCheck(['sites:write'], 'stations:read')).toBe(false);
  });
});

describe('permission hooks', () => {
  beforeEach(resetStore);

  it('useHasPermission reads the store permissions', () => {
    useAuth.setState({ permissions: ['drivers:write'] });
    expect(renderHook(() => useHasPermission('drivers:read')).result.current).toBe(true);
    expect(renderHook(() => useHasPermission('sites:read')).result.current).toBe(false);
  });

  it('useHasAnyPermission is true when one permission matches', () => {
    useAuth.setState({ permissions: ['sites:read'] });
    expect(renderHook(() => useHasAnyPermission(['x:read', 'sites:read'])).result.current).toBe(
      true,
    );
    expect(renderHook(() => useHasAnyPermission(['x:read', 'y:read'])).result.current).toBe(false);
    expect(renderHook(() => useHasAnyPermission([])).result.current).toBe(false);
  });

  it('useHasAllSiteAccess reads the store flag and defaults to false', () => {
    expect(renderHook(() => useHasAllSiteAccess()).result.current).toBe(false);
    useAuth.setState({ hasAllSiteAccess: true });
    expect(renderHook(() => useHasAllSiteAccess()).result.current).toBe(true);
  });

  it('useHasCompanyWidePermission needs both the permission and all-site access', () => {
    useAuth.setState({ permissions: ['pricing:write'], hasAllSiteAccess: false });
    expect(renderHook(() => useHasCompanyWidePermission('pricing:write')).result.current).toBe(
      false,
    );
    useAuth.setState({ hasAllSiteAccess: true });
    expect(renderHook(() => useHasCompanyWidePermission('pricing:write')).result.current).toBe(
      true,
    );
    expect(renderHook(() => useHasCompanyWidePermission('pricing:read')).result.current).toBe(true);
    expect(renderHook(() => useHasCompanyWidePermission('sites:write')).result.current).toBe(false);
  });
});

describe('useAuth', () => {
  beforeEach(() => {
    resetStore();
    localStorage.clear();
    sessionStorage.clear();
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockLoadLanguage.mockClear();
    mockApplyTheme.mockClear();
    mockPost.mockResolvedValue({});
    mockPatch.mockResolvedValue({});
  });

  describe('login', () => {
    it('stores preferences, loads access and logs the login', async () => {
      mockPost.mockResolvedValueOnce({ token: 't', user, role: { id: 'r1', name: 'admin' } });
      mockGet.mockResolvedValueOnce({ permissions: ['stations:read'], hasAllSiteAccess: true });

      await useAuth.getState().login('a@b.c', 'pw', 'captcha');

      expect(mockPost).toHaveBeenCalledWith('/v1/auth/login', {
        email: 'a@b.c',
        password: 'pw',
        recaptchaToken: 'captcha',
      });
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockGet).toHaveBeenCalledWith('/v1/users/me');
      expect(localStorage.getItem('role')).toBe('admin');
      expect(localStorage.getItem('language')).toBe('de');
      expect(localStorage.getItem('timezone')).toBe('Europe/Berlin');
      expect(localStorage.getItem('theme')).toBe('dark');
      expect(mockApplyTheme).toHaveBeenCalledWith('dark');
      expect(mockLoadLanguage).toHaveBeenCalledWith('de');
      const s = useAuth.getState();
      expect(s.isAuthenticated).toBe(true);
      expect(s.user).toEqual(user);
      expect(s.role).toBe('admin');
      expect(s.permissions).toEqual(['stations:read']);
      expect(s.hasAllSiteAccess).toBe(true);
      expect(s.theme).toBe('dark');
      expect(mockPost).toHaveBeenCalledWith('/v1/access-logs/me', { action: 'login' });
    });

    it('a sign-in as another user clears the cache of the previous one', async () => {
      mockPost.mockResolvedValueOnce({ token: 't', user, role: null });
      mockGet.mockResolvedValueOnce({ permissions: [], hasAllSiteAccess: true });
      await useAuth.getState().login('a@b.c', 'pw');
      queryClient.setQueryData(['ai', 'conversations'], [{ id: 'c1', title: 'Admin only' }]);
      const sent = refundTries.next('/refund', ['1'], { amountCents: 100 });
      mockClearDesigner.mockClear();

      // The session ended without a sign-out (expiry), then another user signs in.
      useAuth.setState({ user: null, isAuthenticated: false });
      mockPost.mockResolvedValueOnce({ token: 't', user: { ...user, id: 'u2' }, role: null });
      mockGet.mockResolvedValueOnce({ permissions: [], hasAllSiteAccess: false });
      await useAuth.getState().login('o@b.c', 'pw');

      expect(queryClient.getQueryData(['ai', 'conversations'])).toBeUndefined();
      const next = refundTries.next('/refund', ['1'], { amountCents: 100 });
      expect(next.body.requestId).not.toBe(sent.body.requestId);
      // The previous user's layout designer drafts and floor plan pictures go too.
      expect(mockClearDesigner).toHaveBeenCalledTimes(1);
    });

    it('a sign-in as the same user keeps the cache', async () => {
      mockPost.mockResolvedValueOnce({ token: 't', user, role: null });
      mockGet.mockResolvedValueOnce({ permissions: [], hasAllSiteAccess: true });
      await useAuth.getState().login('a@b.c', 'pw');
      queryClient.setQueryData(['sites'], []);
      mockClearDesigner.mockClear();
      mockPost.mockResolvedValueOnce({ token: 't', user, role: null });
      mockGet.mockResolvedValueOnce({ permissions: [], hasAllSiteAccess: true });
      await useAuth.getState().login('a@b.c', 'pw');

      expect(queryClient.getQueryData(['sites'])).toEqual([]);
      expect(mockClearDesigner).not.toHaveBeenCalled();
      queryClient.clear();
    });

    it('omits the recaptcha token when not given and tolerates a null role', async () => {
      mockPost.mockResolvedValueOnce({ token: 't', user, role: null });
      mockGet.mockResolvedValueOnce({ permissions: [], hasAllSiteAccess: false });

      await useAuth.getState().login('a@b.c', 'pw');

      expect(mockPost).toHaveBeenCalledWith('/v1/auth/login', { email: 'a@b.c', password: 'pw' });
      expect(localStorage.getItem('role')).toBe('');
      expect(useAuth.getState().role).toBeNull();
    });

    it('signs in without permissions or all-site access when the access call fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockPost.mockResolvedValueOnce({ token: 't', user, role: null });
      mockGet.mockRejectedValueOnce(new Error('boom'));

      await useAuth.getState().login('a@b.c', 'pw');

      expect(useAuth.getState().isAuthenticated).toBe(true);
      expect(useAuth.getState().permissions).toEqual([]);
      expect(useAuth.getState().hasAllSiteAccess).toBe(false);
    });

    it('still signs in when the access log call fails', async () => {
      mockPost
        .mockResolvedValueOnce({ token: 't', user, role: null })
        .mockRejectedValueOnce(new Error('log down'));
      mockGet.mockResolvedValueOnce({ permissions: [], hasAllSiteAccess: false });

      await expect(useAuth.getState().login('a@b.c', 'pw')).resolves.toBeUndefined();
      expect(useAuth.getState().isAuthenticated).toBe(true);
    });

    it('throws MustResetPasswordError and stays signed out', async () => {
      mockPost.mockResolvedValueOnce({ mustResetPassword: true });

      const err = await useAuth
        .getState()
        .login('a@b.c', 'pw')
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(MustResetPasswordError);
      expect((err as Error).message).toBe('must_reset_password');
      expect((err as Error).name).toBe('MustResetPasswordError');
      expect(useAuth.getState().isAuthenticated).toBe(false);
    });

    it('records a pending MFA challenge with its challenge id', async () => {
      mockPost.mockResolvedValueOnce({
        mfaRequired: true,
        mfaMethod: 'email',
        mfaToken: 'mt',
        challengeId: 'c1',
      });

      await useAuth.getState().login('a@b.c', 'pw');

      expect(useAuth.getState().mfaPending).toEqual({
        mfaRequired: true,
        mfaMethod: 'email',
        mfaToken: 'mt',
        challengeId: 'c1',
      });
      expect(useAuth.getState().isAuthenticated).toBe(false);
      expect(mockGet).not.toHaveBeenCalled();
    });

    it('records a pending MFA challenge without a challenge id', async () => {
      mockPost.mockResolvedValueOnce({ mfaRequired: true, mfaMethod: 'totp', mfaToken: 'mt' });

      await useAuth.getState().login('a@b.c', 'pw');

      expect(useAuth.getState().mfaPending).toEqual({
        mfaRequired: true,
        mfaMethod: 'totp',
        mfaToken: 'mt',
      });
    });
  });

  describe('MFA state', () => {
    it('completeMfaLogin signs in and clears the pending challenge', async () => {
      useAuth.setState({ signedOut: true });
      useAuth.getState().setMfaPending({ mfaRequired: true, mfaMethod: 'totp', mfaToken: 'mt' });
      mockGet.mockResolvedValueOnce({ permissions: ['users:read'], hasAllSiteAccess: true });

      await useAuth.getState().completeMfaLogin(user, 'operator');

      const s = useAuth.getState();
      expect(s.mfaPending).toBeNull();
      expect(s.isAuthenticated).toBe(true);
      // A sign-in after Log Out keeps the page of a later expired session again.
      expect(s.signedOut).toBe(false);
      expect(s.role).toBe('operator');
      expect(s.permissions).toEqual(['users:read']);
      expect(s.hasAllSiteAccess).toBe(true);
      expect(mockGet).toHaveBeenCalledWith('/v1/users/me');
      expect(localStorage.getItem('role')).toBe('operator');
      expect(localStorage.getItem('theme')).toBe('dark');
      expect(mockLoadLanguage).toHaveBeenCalledWith('de');
      expect(mockPost).toHaveBeenCalledWith('/v1/access-logs/me', { action: 'login' });
    });

    it('completeMfaLogin stores an empty role and empty permissions on failure', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockGet.mockRejectedValueOnce(new Error('x'));

      await useAuth.getState().completeMfaLogin(user, null);

      expect(localStorage.getItem('role')).toBe('');
      expect(useAuth.getState().permissions).toEqual([]);
      expect(useAuth.getState().hasAllSiteAccess).toBe(false);
    });

    it('clearMfaPending removes the challenge', () => {
      useAuth.getState().setMfaPending({ mfaRequired: true, mfaMethod: 'sms', mfaToken: 'm' });
      expect(useAuth.getState().mfaPending?.mfaMethod).toBe('sms');
      useAuth.getState().clearMfaPending();
      expect(useAuth.getState().mfaPending).toBeNull();
    });
  });

  describe('logout', () => {
    it('revokes on the server, then clears local state', async () => {
      useAuth.setState({
        user,
        role: 'admin',
        permissions: ['a:read'],
        hasAllSiteAccess: true,
        isAuthenticated: true,
      });
      localStorage.setItem('role', 'admin');

      await useAuth.getState().logout();

      expect(mockPost).toHaveBeenCalledWith('/v1/access-logs/me', { action: 'logout' });
      expect(mockPost).toHaveBeenCalledWith('/v1/auth/logout', {});
      expect(localStorage.getItem('role')).toBeNull();
      expect(sessionStorage.getItem('noAutoLogin')).toBe('true');
      const s = useAuth.getState();
      expect(s.user).toBeNull();
      expect(s.role).toBeNull();
      expect(s.permissions).toEqual([]);
      expect(s.hasAllSiteAccess).toBe(false);
      expect(s.isAuthenticated).toBe(false);
      // The sign-in page then gets no returnTo of the page the user left.
      expect(s.signedOut).toBe(true);
    });

    it('clears the query cache and the AI budget notices, and closes the AI panel', async () => {
      useAuth.setState({ user, isAuthenticated: true });
      useAiUsageNotices.getState().record({
        eventType: 'ai.usage.threshold',
        scope: 'company',
        level: 'warn',
        percent: 80,
      });
      expect(useAiUsageNotices.getState().notices).toHaveLength(1);
      queryClient.setQueryData(['ai', 'conversations'], [{ id: 'c1', title: 'Admin only' }]);
      useAiPanelStore.getState().openWithContext({ kind: 'station', id: 'sta_1' });

      await useAuth.getState().logout();

      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(useAiUsageNotices.getState().notices).toEqual([]);
      expect(useAiPanelStore.getState().open).toBe(false);
      expect(useAiPanelStore.getState().request).toBeNull();
    });

    it('deletes the layout designer drafts and floor plan pictures kept in this browser', async () => {
      useAuth.setState({ user, isAuthenticated: true });
      mockClearDesigner.mockClear();

      await useAuth.getState().logout();

      expect(mockClearDesigner).toHaveBeenCalledTimes(1);
    });

    it('removes the frame that still holds the last printed file', async () => {
      URL.createObjectURL = vi.fn(() => 'blob:invoice');
      URL.revokeObjectURL = vi.fn();
      useAuth.setState({ user, isAuthenticated: true });
      printPdf(new Blob(['%PDF']));
      expect(document.querySelectorAll('iframe')).toHaveLength(1);

      await useAuth.getState().logout();

      expect(document.querySelectorAll('iframe')).toHaveLength(0);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:invoice');
    });

    it('clears the cache even when the server call fails', async () => {
      useAuth.setState({ user, isAuthenticated: true });
      queryClient.setQueryData(['drivers'], []);
      mockPost.mockRejectedValue(new Error('offline'));

      await useAuth.getState().logout();

      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    });

    it.each([
      ['answers', () => Promise.resolve({}), false],
      ['knows no session', () => Promise.reject(new ApiError(401, null)), false],
      ['refuses too many requests', () => Promise.reject(new ApiError(429, null)), true],
      ['is not reached', () => Promise.reject(new TypeError('Failed to fetch')), true],
    ])('says whether the sign-out was confirmed: the server %s', async (_name, answer, open) => {
      useAuth.setState({ user, isAuthenticated: true, signOutNotConfirmed: false });
      mockPost.mockImplementation(answer);

      await useAuth.getState().logout();

      expect(useAuth.getState().isAuthenticated).toBe(false);
      expect(useAuth.getState().signOutNotConfirmed).toBe(open);
    });

    it('clears local state even when the server call fails', async () => {
      useAuth.setState({ user, isAuthenticated: true });
      mockPost.mockRejectedValue(new Error('offline'));

      await useAuth.getState().logout();

      expect(useAuth.getState().isAuthenticated).toBe(false);
      expect(useAuth.getState().user).toBeNull();
    });
  });

  describe('hydrate', () => {
    it('signs in from /v1/users/me', async () => {
      mockGet.mockResolvedValueOnce({
        ...user,
        roleId: 'r1',
        role: { id: 'r1', name: 'admin' },
        permissions: ['sites:write'],
        hasAllSiteAccess: true,
      });

      useAuth.getState().hydrate();
      expect(useAuth.getState().isHydrating).toBe(true);
      await vi.waitFor(() => {
        expect(useAuth.getState().isHydrating).toBe(false);
      });

      const s = useAuth.getState();
      expect(mockGet).toHaveBeenCalledWith('/v1/users/me');
      expect(s.isAuthenticated).toBe(true);
      expect(s.user).toEqual({ ...user, uiTheme: 'default' });
      expect(s.role).toBe('admin');
      expect(s.permissions).toEqual(['sites:write']);
      expect(s.hasAllSiteAccess).toBe(true);
      expect(s.theme).toBe('dark');
      expect(localStorage.getItem('role')).toBe('admin');
      expect(localStorage.getItem('timezone')).toBe('Europe/Berlin');
      expect(mockApplyTheme).toHaveBeenCalledWith('dark');
    });

    it('stores an empty role when the user has none', async () => {
      mockGet.mockResolvedValueOnce({
        ...user,
        roleId: '',
        role: null,
        permissions: [],
        hasAllSiteAccess: false,
      });

      useAuth.getState().hydrate();
      await vi.waitFor(() => {
        expect(useAuth.getState().isHydrating).toBe(false);
      });

      expect(localStorage.getItem('role')).toBe('');
      expect(useAuth.getState().role).toBeNull();
      expect(useAuth.getState().hasAllSiteAccess).toBe(false);
    });

    it('marks the API down on a network TypeError', async () => {
      mockGet.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      useAuth.getState().hydrate();
      await vi.waitFor(() => {
        expect(useAuth.getState().isHydrating).toBe(false);
      });

      expect(useAuth.getState().apiDown).toBe(true);
    });

    it('retryConnection clears apiDown and hydrates again', async () => {
      useAuth.setState({ apiDown: true, isHydrating: false });
      mockGet.mockResolvedValueOnce({ ...user, roleId: 'r', role: null, permissions: [] });

      useAuth.getState().retryConnection();
      expect(useAuth.getState().apiDown).toBe(false);
      expect(useAuth.getState().isHydrating).toBe(true);
      await vi.waitFor(() => {
        expect(useAuth.getState().isAuthenticated).toBe(true);
      });
    });
  });

  describe('preferences', () => {
    it('setLanguage stores, loads and persists for a signed-in user', async () => {
      useAuth.setState({ user });
      await useAuth.getState().setLanguage('zh');
      expect(localStorage.getItem('language')).toBe('zh');
      expect(mockLoadLanguage).toHaveBeenCalledWith('zh');
      expect(useAuth.getState().user?.language).toBe('zh');
      expect(mockPatch).toHaveBeenCalledWith('/v1/users/me', { language: 'zh' });
    });

    it('setLanguage does not call the API when signed out', async () => {
      await useAuth.getState().setLanguage('es');
      expect(localStorage.getItem('language')).toBe('es');
      expect(mockLoadLanguage).toHaveBeenCalledWith('es');
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it('setTimezone stores and persists for a signed-in user', async () => {
      useAuth.setState({ user });
      await useAuth.getState().setTimezone('Asia/Seoul');
      expect(localStorage.getItem('timezone')).toBe('Asia/Seoul');
      expect(useAuth.getState().user?.timezone).toBe('Asia/Seoul');
      expect(mockPatch).toHaveBeenCalledWith('/v1/users/me', { timezone: 'Asia/Seoul' });
    });

    it('setTimezone does not call the API when signed out', async () => {
      await useAuth.getState().setTimezone('UTC');
      expect(localStorage.getItem('timezone')).toBe('UTC');
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it('setTheme applies, stores and persists for a signed-in user', async () => {
      useAuth.setState({ user });
      await useAuth.getState().setTheme('light');
      expect(localStorage.getItem('theme')).toBe('light');
      expect(mockApplyTheme).toHaveBeenCalledWith('light');
      expect(useAuth.getState().theme).toBe('light');
      expect(useAuth.getState().user?.themePreference).toBe('light');
      expect(mockPatch).toHaveBeenCalledWith('/v1/users/me', { themePreference: 'light' });
    });

    it('setTheme applies locally when signed out', async () => {
      await useAuth.getState().setTheme('dark');
      expect(useAuth.getState().theme).toBe('dark');
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it('applyLanguageLocal updates without an API call', async () => {
      useAuth.setState({ user });
      await useAuth.getState().applyLanguageLocal('zh');
      expect(localStorage.getItem('language')).toBe('zh');
      expect(mockLoadLanguage).toHaveBeenCalledWith('zh');
      expect(useAuth.getState().user?.language).toBe('zh');
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it('applyLanguageLocal leaves a signed-out store without a user', async () => {
      await useAuth.getState().applyLanguageLocal('zh');
      expect(useAuth.getState().user).toBeNull();
    });

    it('applyTimezoneLocal updates without an API call', () => {
      useAuth.setState({ user });
      useAuth.getState().applyTimezoneLocal('America/Denver');
      expect(localStorage.getItem('timezone')).toBe('America/Denver');
      expect(useAuth.getState().user?.timezone).toBe('America/Denver');
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it('applyTimezoneLocal only stores when signed out', () => {
      useAuth.getState().applyTimezoneLocal('UTC');
      expect(localStorage.getItem('timezone')).toBe('UTC');
      expect(useAuth.getState().user).toBeNull();
    });
  });
});
