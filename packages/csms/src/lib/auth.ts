// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { setViewerTimezone } from './viewer-timezone';
import { create } from 'zustand';
import { hasPermission } from '@evtivity/lib/permissions';
import { api, ApiError } from './api';
import { pageAccount } from './page-account';
import { setActionLogPermissionSource } from './action-log-permissions';
import { removePrintedPdf } from './print-pdf';
import { queryClient } from './query';
import { broadcastAuth, listenAuthBroadcast } from './auth-broadcast';
import { useAiPanelStore } from '../components/ai/use-ai-panel-store';
import { useAiUsageNotices } from '../components/ai/usage/usage-notices';
import { refundTries } from '../components/payments/refund-tries';
import { clearDesignerBrowserData } from '../components/layout/designer/designer-browser-data';
import { loadLanguage } from '../i18n';
import {
  adoptUiTheme,
  applyTheme,
  applyUiTheme,
  resolveInitialTheme,
  resolveInitialUiTheme,
  writeStored,
  type Theme,
  type UiTheme,
} from './theme';
import { mfaPendingFromReply, type MfaPendingReply, type MfaPendingState } from './mfa-pending';
import type { UserAccessScope } from '@evtivity/lib/user-access-scope';
import {
  mfaEnrollmentFromReply,
  type MfaEnrollmentReply,
  type MfaEnrollmentState,
} from './mfa-enrollment';

export class MustResetPasswordError extends Error {
  constructor() {
    super('must_reset_password');
    this.name = 'MustResetPasswordError';
  }
}

export interface User {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  language: string;
  timezone: string;
  /** The Mode, light or dark. */
  themePreference: Theme;
  /** The theme: default, soft or high-contrast. */
  uiTheme?: UiTheme;
}

interface LoginResponse {
  token: string;
  user: User;
  role: { id: string; name: string } | null;
}

interface MustResetPasswordResponse {
  mustResetPassword: true;
}

interface MeResponse extends User {
  roleId: string;
  role: { id: string; name: string } | null;
  themePreference: Theme;
  permissions: string[];
  hasAllSiteAccess: boolean;
  accessScope?: UserAccessScope;
  fleetIds?: string[];
}

interface AccessInfo {
  permissions: string[];
  hasAllSiteAccess: boolean;
  accessScope: UserAccessScope;
  fleetIds: string[];
}

/** The access fields of a /v1/users/me reply; an older API without them means the sites scope. */
function accessOf(me: MeResponse): AccessInfo {
  return {
    permissions: me.permissions,
    hasAllSiteAccess: me.hasAllSiteAccess,
    accessScope: me.accessScope === 'fleets' ? 'fleets' : 'sites',
    fleetIds: me.fleetIds ?? [],
  };
}

/**
 * Read the signed-in user's permissions and site scope from /v1/users/me.
 * A failed call yields no permissions and no all-site access: the UI then
 * hides controls, and the API stays the enforcing layer.
 */
async function fetchAccessInfo(): Promise<AccessInfo> {
  try {
    const me = await api.get<MeResponse>('/v1/users/me');
    return accessOf(me);
  } catch (err) {
    console.warn('Could not load the current user access, signing in without it', err);
    return { permissions: [], hasAllSiteAccess: false, accessScope: 'sites', fleetIds: [] };
  }
}

interface AuthState {
  user: User | null;
  role: string | null;
  permissions: string[];
  /**
   * Whether the user can access every site (users.hasAllSiteAccess). Company-wide
   * money and configuration routes answer 404 to a site-restricted user, so the
   * UI hides their controls. Unknown (signed out, or /v1/users/me failed) means
   * false: hiding a control is the safe side, and the API enforces access anyway.
   */
  hasAllSiteAccess: boolean;
  /**
   * `fleets` for a fleet user: it reaches only the fleets in `fleetIds` (the
   * Fleets pages); the API answers 404 everywhere else.
   */
  accessScope: UserAccessScope;
  fleetIds: string[];
  /** The Mode (light or dark). */
  theme: Theme;
  /** The theme (Default, Soft, High Contrast). */
  uiTheme: UiTheme;
  isAuthenticated: boolean;
  /** The user chose Log Out: the next sign-in opens the dashboard, not the page they left. */
  signedOut: boolean;
  isHydrating: boolean;
  apiDown: boolean;
  /** The last sign-out got no answer: the session of this browser may still be open. */
  signOutNotConfirmed: boolean;
  mfaPending: MfaPendingState | null;
  /** The MFA setup a sign-in requires before its session (the /mfa-setup page). Memory only. */
  mfaEnrollment: MfaEnrollmentState | null;
  login: (email: string, password: string, recaptchaToken?: string) => Promise<void>;
  completeMfaLogin: (user: User, role: string | null) => Promise<void>;
  setMfaPending: (state: MfaPendingState) => void;
  clearMfaPending: () => void;
  setMfaEnrollment: (state: MfaEnrollmentState) => void;
  clearMfaEnrollment: () => void;
  logout: () => Promise<void>;
  hydrate: () => void;
  /** Reads the access scope and fleets again (a fleet user's fleets changed). */
  refreshAccess: () => Promise<void>;
  retryConnection: () => void;
  setLanguage: (language: string) => Promise<void>;
  setTimezone: (timezone: string) => Promise<void>;
  setTheme: (theme: Theme) => Promise<void>;
  setUiTheme: (uiTheme: UiTheme) => Promise<void>;
  /**
   * Apply language locally only (localStorage + loadLanguage + Zustand state).
   * Use when the caller has already persisted the value via another endpoint
   * (e.g. PATCH /v1/users/me with language in the body) and just needs to
   * refresh the client-side bundle, avoiding a redundant API round-trip.
   */
  applyLanguageLocal: (language: string) => Promise<void>;
  applyTimezoneLocal: (timezone: string) => void;
}

function getInitialState(): {
  role: string | null;
  theme: Theme;
  uiTheme: UiTheme;
  isAuthenticated: boolean;
} {
  return {
    role: null,
    theme: resolveInitialTheme(),
    uiTheme: resolveInitialUiTheme(),
    isAuthenticated: false,
  };
}

const initial = getInitialState();

/**
 * Check if a user has a specific permission, as the API does (`hasPermission`):
 * write implies read for the same resource, and read implies search.
 */
export function hasPermissionCheck(userPermissions: string[], required: string): boolean {
  return hasPermission(userPermissions, required);
}

/**
 * Hook: returns true if the current user has the given permission.
 * Write implies read for the same resource.
 */
export function useHasPermission(perm: string): boolean {
  const permissions = useAuth((s) => s.permissions);
  return hasPermissionCheck(permissions, perm);
}

/**
 * Hook: returns true if the current user can access all sites. Combine it with
 * useHasPermission for controls that call company-wide routes (invoices,
 * payments, pricing writes, the notification log, notification settings writes).
 */
export function useHasAllSiteAccess(): boolean {
  return useAuth((s) => s.hasAllSiteAccess);
}

/** Hook: returns true for a fleet user, who sees only its fleets. */
export function useIsFleetUser(): boolean {
  return useAuth((s) => s.accessScope === 'fleets');
}

/**
 * Hook: returns true if the current user has the permission and access to all
 * sites, which a company-wide route needs on top of the permission.
 */
export function useHasCompanyWidePermission(perm: string): boolean {
  const permissions = useAuth((s) => s.permissions);
  const hasAllSiteAccess = useAuth((s) => s.hasAllSiteAccess);
  return hasAllSiteAccess && hasPermissionCheck(permissions, perm);
}

/**
 * Hook: returns true if the current user has any of the given permissions.
 */
export function useHasAnyPermission(perms: string[]): boolean {
  const permissions = useAuth((s) => s.permissions);
  return perms.some((p) => hasPermissionCheck(permissions, p));
}

/**
 * The user whose data the query cache holds. Query keys carry no user id, so
 * a sign-in as anyone else (after an expired session, or an SSO return in the
 * same tab) drops the cache first: the next user never sees the previous
 * user's conversations, drivers or sessions.
 */
let cachedUserId: string | null = null;

function adoptCacheFor(userId: string): void {
  if (cachedUserId !== null && cachedUserId !== userId) clearClientData();
  cachedUserId = userId;
  broadcastAuth({ type: 'signed-in', userId });
}

/**
 * Drops every cached query, the remembered refunds and the AI budget notices, closes the AI panel, as the portal does at
 * sign-out, removes the last printed file from the page, and deletes the layout designer's unsaved changes and floor plan
 * pictures kept in this browser.
 */
function clearClientData(): void {
  queryClient.clear();
  useAiPanelStore.getState().reset();
  useAiUsageNotices.getState().clear();
  refundTries.clear();
  removePrintedPdf();
  void clearDesignerBrowserData();
  cachedUserId = null;
}

const SIGNED_OUT_STATE = {
  user: null,
  role: null,
  permissions: [],
  hasAllSiteAccess: false,
  accessScope: 'sites',
  fleetIds: [],
  isAuthenticated: false,
  signedOut: true,
} satisfies Partial<AuthState>;

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  role: initial.role,
  permissions: [],
  hasAllSiteAccess: false,
  accessScope: 'sites',
  fleetIds: [],
  theme: initial.theme,
  uiTheme: initial.uiTheme,
  isAuthenticated: initial.isAuthenticated,
  signedOut: false,
  isHydrating: true,
  apiDown: false,
  signOutNotConfirmed: false,
  mfaPending: null,
  mfaEnrollment: null,

  login: async (email: string, password: string, recaptchaToken?: string) => {
    const body: Record<string, string> = { email, password };
    if (recaptchaToken != null) body['recaptchaToken'] = recaptchaToken;
    const data = await api.post<
      LoginResponse | MfaPendingReply | MfaEnrollmentReply | MustResetPasswordResponse
    >('/v1/auth/login', body);

    if ('mustResetPassword' in data) {
      throw new MustResetPasswordError();
    }

    if ('mfaEnrollmentRequired' in data) {
      set({ mfaEnrollment: mfaEnrollmentFromReply(data), mfaPending: null });
      return;
    }

    if ('mfaRequired' in data) {
      set({ mfaPending: mfaPendingFromReply(data) });
      return;
    }

    const loginData = data;
    localStorage.setItem('role', loginData.role?.name ?? '');
    localStorage.setItem('language', loginData.user.language);
    localStorage.setItem('timezone', loginData.user.timezone);
    localStorage.setItem('theme', loginData.user.themePreference);
    applyTheme(loginData.user.themePreference);
    const uiTheme = adoptUiTheme(loginData.user.uiTheme);
    await loadLanguage(loginData.user.language);
    adoptCacheFor(loginData.user.id);

    const access = await fetchAccessInfo();

    set({
      user: loginData.user,
      role: loginData.role?.name ?? null,
      permissions: access.permissions,
      hasAllSiteAccess: access.hasAllSiteAccess,
      accessScope: access.accessScope,
      fleetIds: access.fleetIds,
      theme: loginData.user.themePreference,
      uiTheme,
      isAuthenticated: true,
      apiDown: false,
      signOutNotConfirmed: false,
      signedOut: false,
      mfaPending: null,
    });
    api.post('/v1/access-logs/me', { action: 'login' }).catch(() => {});
  },

  completeMfaLogin: async (user: User, role: string | null) => {
    localStorage.setItem('role', role ?? '');
    localStorage.setItem('language', user.language);
    localStorage.setItem('timezone', user.timezone);
    localStorage.setItem('theme', user.themePreference);
    applyTheme(user.themePreference);
    const uiTheme = adoptUiTheme(user.uiTheme);
    await loadLanguage(user.language);
    adoptCacheFor(user.id);

    const access = await fetchAccessInfo();

    set({
      user,
      role,
      permissions: access.permissions,
      hasAllSiteAccess: access.hasAllSiteAccess,
      accessScope: access.accessScope,
      fleetIds: access.fleetIds,
      theme: user.themePreference,
      uiTheme,
      isAuthenticated: true,
      apiDown: false,
      signOutNotConfirmed: false,
      signedOut: false,
      mfaPending: null,
      mfaEnrollment: null,
    });
    api.post('/v1/access-logs/me', { action: 'login' }).catch(() => {});
  },

  setMfaPending: (state: MfaPendingState) => {
    set({ mfaPending: state });
  },

  clearMfaPending: () => {
    set({ mfaPending: null });
  },

  setMfaEnrollment: (state: MfaEnrollmentState) => {
    set({ mfaEnrollment: state, mfaPending: null });
  },

  clearMfaEnrollment: () => {
    set({ mfaEnrollment: null });
  },

  logout: async () => {
    api.post('/v1/access-logs/me', { action: 'logout' }).catch(() => {});
    let confirmed = true;
    try {
      // Wait for the server-side refresh-token revocation to land before
      // clearing local state. Fire-and-forget would race the unload event:
      // if the tab closes before the request flushes, csms_refresh stays
      // usable on the server until natural expiry. Mirrors the portal
      // logout pattern.
      await api.post('/v1/auth/logout', {});
    } catch (err) {
      // Clear state even if the server call fails.
      // A 401 says that the session was over already.
      confirmed = err instanceof ApiError && err.status === 401;
      console.warn('Logout request failed, clearing the local session anyway', err);
    }
    localStorage.removeItem('role');
    sessionStorage.setItem('noAutoLogin', 'true');
    // The next user to sign in on this tab must not see this user's data.
    clearClientData();
    set({ ...SIGNED_OUT_STATE, signOutNotConfirmed: !confirmed });
    broadcastAuth({ type: 'signed-out' });
  },

  hydrate: () => {
    set({ isHydrating: true });
    api
      .get<MeResponse>('/v1/users/me')
      .then((me) => {
        localStorage.setItem('role', me.role?.name ?? '');
        localStorage.setItem('language', me.language);
        localStorage.setItem('timezone', me.timezone);
        localStorage.setItem('theme', me.themePreference);
        applyTheme(me.themePreference);
        const uiTheme = adoptUiTheme(me.uiTheme);
        void loadLanguage(me.language);
        adoptCacheFor(me.id);
        set({
          user: {
            id: me.id,
            email: me.email,
            firstName: me.firstName,
            lastName: me.lastName,
            language: me.language,
            timezone: me.timezone,
            themePreference: me.themePreference,
            uiTheme,
          },
          theme: me.themePreference,
          uiTheme,
          role: me.role?.name ?? null,
          ...accessOf(me),
          isAuthenticated: true,
          signedOut: false,
          isHydrating: false,
        });
      })
      .catch((err: unknown) => {
        // Network error or gateway error (API unreachable)
        if (
          err instanceof TypeError ||
          // Too many requests from this network: the session may still be good.
          (err instanceof ApiError && (err.isServerDown || err.status === 429))
        ) {
          set({ apiDown: true, isHydrating: false });
          return;
        }
        // Keep the language: the sign-in and legal pages stay in the visitor's language.
        localStorage.removeItem('role');
        set({
          user: null,
          role: null,
          permissions: [],
          hasAllSiteAccess: false,
          accessScope: 'sites',
          fleetIds: [],
          isAuthenticated: false,
          isHydrating: false,
        });
      });
  },

  refreshAccess: async () => {
    if (!get().isAuthenticated) return;
    try {
      const me = await api.get<MeResponse>('/v1/users/me');
      set(accessOf(me));
    } catch (err: unknown) {
      console.warn('Reading the access scope again failed', err);
    }
  },

  retryConnection: () => {
    set({ apiDown: false, isHydrating: true });
    get().hydrate();
  },

  setLanguage: async (language: string) => {
    localStorage.setItem('language', language);
    await loadLanguage(language);
    const user = get().user;
    if (user != null) {
      set({ user: { ...user, language } });
      await api.patch('/v1/users/me', { language });
    }
  },

  setTimezone: async (timezone: string) => {
    localStorage.setItem('timezone', timezone);
    const user = get().user;
    if (user != null) {
      set({ user: { ...user, timezone } });
      await api.patch('/v1/users/me', { timezone });
    }
  },

  // A failed save puts the previous choice back and rejects, so the caller can say so.
  setTheme: async (theme: Theme) => {
    const previous = get().theme;
    const show = (value: Theme): void => {
      writeStored('theme', value);
      applyTheme(value);
      set({ theme: value });
    };
    show(theme);
    const user = get().user;
    if (user != null) {
      set({ user: { ...user, themePreference: theme } });
      try {
        await api.patch('/v1/users/me', { themePreference: theme });
      } catch (err) {
        show(previous);
        set({ user: { ...user, themePreference: previous } });
        throw err;
      }
    }
  },

  setUiTheme: async (uiTheme: UiTheme) => {
    const previous = get().uiTheme;
    const show = (value: UiTheme): void => {
      writeStored('ui_theme', value);
      applyUiTheme(value);
      set({ uiTheme: value });
    };
    show(uiTheme);
    const user = get().user;
    if (user != null) {
      set({ user: { ...user, uiTheme } });
      try {
        await api.patch('/v1/users/me', { uiTheme });
      } catch (err) {
        show(previous);
        set({ user: { ...user, uiTheme: previous } });
        throw err;
      }
    }
  },

  applyLanguageLocal: async (language: string) => {
    localStorage.setItem('language', language);
    await loadLanguage(language);
    const user = get().user;
    if (user != null) {
      set({ user: { ...user, language } });
    }
  },

  applyTimezoneLocal: (timezone: string) => {
    localStorage.setItem('timezone', timezone);
    const user = get().user;
    if (user != null) {
      set({ user: { ...user, timezone } });
    }
  },
}));

// Times in another zone than the user's name it (lib/viewer-timezone.ts).
useAuth.subscribe((state) => {
  setViewerTimezone(state.user?.timezone ?? null);
});

// The action log posts only for a user with logs:write.
setActionLogPermissionSource(() => useAuth.getState().permissions);

/**
 * Another tab signed out or signed in as someone else. The cookie session is
 * shared, so this tab drops the earlier user's cached data and permissions at
 * once instead of showing them until a reload.
 */
listenAuthBroadcast((message) => {
  const state = useAuth.getState();
  if (message.type === 'signed-out') {
    if (!state.isAuthenticated) return;
    localStorage.removeItem('role');
    sessionStorage.setItem('noAutoLogin', 'true');
    clearClientData();
    useAuth.setState(SIGNED_OUT_STATE);
    return;
  }
  if (state.user?.id === message.userId) return;
  if (state.isAuthenticated) {
    clearClientData();
    useAuth.setState({ ...SIGNED_OUT_STATE, signedOut: false });
  }
  state.hydrate();
});

// Requests name the account of this tab, and other tabs learn of a sign-in or sign-out.
useAuth.subscribe((state) => {
  pageAccount.set(state.user?.id ?? null);
});
