// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { create } from 'zustand';
import { api, ApiError } from './api';
import { pageAccount } from './page-account';
import { queryClient } from './query';
import { forgetReturnPath } from './return-path';
import { loadLanguage } from '../i18n/index';
import {
  adoptUiTheme,
  applyTheme,
  applyUiTheme,
  resolveInitialTheme,
  storedUiTheme,
  type Theme,
  type UiTheme,
} from './theme';
import { mfaPendingFromReply, type MfaPendingReply, type MfaPendingState } from './mfa-pending';
import {
  isMfaEnrollmentReply,
  mfaEnrollmentFromReply,
  type MfaEnrollmentReply,
  type MfaEnrollmentState,
} from './mfa-enrollment';
import type { PriceDisplay } from '@evtivity/lib/price-display';

export interface Driver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: string;
  timezone: string;
  /** The Mode, light or dark. */
  themePreference: Theme;
  /** The theme: default, soft or high-contrast. */
  uiTheme?: UiTheme;
  distanceUnit: 'miles' | 'km';
  // Null follows the company setting (see usePriceDisplay).
  priceDisplay: PriceDisplay | null;
  isActive: boolean;
  emailVerified: boolean;
  /** The corrected address that waits for its link, null without one. */
  pendingEmail?: string | null;
  /** From /me: the legal documents still to accept or acknowledge. */
  legalOwed?: {
    key: string;
    versionId: string;
    versionNumber: number;
    requirement: string;
  }[];
}

interface LoginResponse {
  driver: Driver;
}

interface AuthState {
  driver: Driver | null;
  isAuthenticated: boolean;
  isHydrating: boolean;
  apiDown: boolean;
  /** The last sign-out got no answer: the session of this browser may still be open. */
  signOutNotConfirmed: boolean;
  /** The Mode (light or dark). */
  theme: Theme;
  /** The theme (Default, Soft, High Contrast). */
  uiTheme: UiTheme;
  mfaPending: MfaPendingState | null;
  /** Required MFA: the setup the sign-in asks for before it issues a session. Memory only. */
  mfaEnrollment: MfaEnrollmentState | null;
  login: (email: string, password: string, recaptchaToken?: string) => Promise<void>;
  register: (data: {
    firstName: string;
    lastName: string;
    email: string;
    password: string;
    phone?: string;
    recaptchaToken?: string;
    /** The portal language the visitor registers in (the new account's language). */
    language?: string;
    /** A generated avatar chosen on the form, stored with the new account. */
    avatar?: { style: 'avataaars'; seed: string; options: Record<string, string | number> };
    /** The current version of every owed legal document the visitor checked. */
    legalAcceptances?: { documentKey: string; versionId: string }[];
  }) => Promise<void>;
  completeMfaLogin: (driver: Driver) => Promise<void>;
  clearMfaPending: () => void;
  setMfaEnrollment: (state: MfaEnrollmentState) => void;
  clearMfaEnrollment: () => void;
  logout: () => Promise<void>;
  /** Clears the signed-in state on this browser without a server call (the account is gone). */
  endLocalSession: () => void;
  hydrate: () => void;
  retryConnection: () => void;
  /** Loads the signed-in driver again (after the email was verified). Nothing while signed out. */
  refreshDriver: () => Promise<void>;
  setLanguage: (lang: string) => Promise<void>;
  setTimezone: (tz: string) => Promise<void>;
  setTheme: (theme: Theme) => Promise<void>;
  setUiTheme: (uiTheme: UiTheme) => Promise<void>;
  setDistanceUnit: (unit: 'miles' | 'km') => Promise<void>;
  applyLanguageLocal: (lang: string) => Promise<void>;
  applyTimezoneLocal: (tz: string) => void;
  applyThemeLocal: (theme: Theme) => void;
  applyUiThemeLocal: (uiTheme: UiTheme) => void;
  applyDistanceUnitLocal: (unit: 'miles' | 'km') => void;
}

/** The newest `refreshDriver`: an older one that is still on its way does not count. */
let lastRefresh = 0;

export const useAuth = create<AuthState>((set, get) => ({
  driver: null,
  isAuthenticated: false,
  isHydrating: true,
  apiDown: false,
  signOutNotConfirmed: false,
  theme: resolveInitialTheme(),
  uiTheme: storedUiTheme(),
  mfaPending: null,
  mfaEnrollment: null,

  login: async (email: string, password: string, recaptchaToken?: string) => {
    const body: Record<string, string> = { email, password };
    if (recaptchaToken != null) body['recaptchaToken'] = recaptchaToken;
    const data = await api.post<LoginResponse | MfaPendingReply | MfaEnrollmentReply>(
      '/v1/portal/auth/login',
      body,
    );

    if (isMfaEnrollmentReply(data)) {
      set({ mfaEnrollment: mfaEnrollmentFromReply(data), mfaPending: null });
      return;
    }
    if ('mfaRequired' in data) {
      set({ mfaPending: mfaPendingFromReply(data) });
      return;
    }

    const loginData = data;
    localStorage.setItem('portal_language', loginData.driver.language);
    localStorage.setItem('portal_timezone', loginData.driver.timezone);
    localStorage.setItem('portal_theme', loginData.driver.themePreference);
    localStorage.setItem('portal_distance_unit', loginData.driver.distanceUnit);
    applyTheme(loginData.driver.themePreference);
    const uiTheme = adoptUiTheme(loginData.driver.uiTheme);
    await loadLanguage(loginData.driver.language);
    set({
      driver: loginData.driver,
      theme: loginData.driver.themePreference,
      uiTheme,
      isAuthenticated: true,
      apiDown: false,
      signOutNotConfirmed: false,
      mfaPending: null,
    });
    api.post('/v1/portal/access-logs', { action: 'login' }).catch(() => {});
  },

  // The API answers the same for a new and a known email and signs nobody in:
  // the driver opens the emailed link, then signs in.
  register: async (body) => {
    await api.post('/v1/portal/auth/register', body);
  },

  completeMfaLogin: async (driver: Driver) => {
    localStorage.setItem('portal_language', driver.language);
    localStorage.setItem('portal_timezone', driver.timezone);
    localStorage.setItem('portal_theme', driver.themePreference);
    localStorage.setItem('portal_distance_unit', driver.distanceUnit);
    applyTheme(driver.themePreference);
    const uiTheme = adoptUiTheme(driver.uiTheme);
    await loadLanguage(driver.language);
    set({
      driver,
      theme: driver.themePreference,
      uiTheme,
      isAuthenticated: true,
      apiDown: false,
      signOutNotConfirmed: false,
      mfaPending: null,
      mfaEnrollment: null,
    });
    api.post('/v1/portal/access-logs', { action: 'login' }).catch(() => {});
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
    api.post('/v1/portal/access-logs', { action: 'logout' }).catch(() => {});
    let confirmed = true;
    try {
      await api.post('/v1/portal/auth/logout', {});
    } catch (err) {
      // Clear state even if the server call fails
      // A 401 says that the session was over already.
      confirmed = err instanceof ApiError && err.status === 401;
      console.warn('Logout request failed, clearing the local session anyway', err);
    }
    get().endLocalSession();
    set({ signOutNotConfirmed: !confirmed });
  },

  endLocalSession: () => {
    // Prevent auto-login from firing after logout
    sessionStorage.setItem('noAutoLogin', 'true');
    // Clear all portal localStorage keys
    localStorage.removeItem('evtivity-driver-location');
    localStorage.removeItem('portal_language');
    localStorage.removeItem('portal_timezone');
    localStorage.removeItem('portal_theme');
    localStorage.removeItem('portal_ui_theme');
    localStorage.removeItem('portal_distance_unit');
    // The keys of a guest start stay: this browser may still have to ask what became of it.
    forgetReturnPath();
    set({ driver: null, isAuthenticated: false });
    // Drop every cached driver query (billing, sessions, payment methods), so
    // the next driver to sign in on this browser never sees this driver's data.
    queryClient.clear();
  },

  hydrate: () => {
    api
      .get<Driver>('/v1/portal/auth/me')
      .then((driver) => {
        localStorage.setItem('portal_language', driver.language);
        localStorage.setItem('portal_timezone', driver.timezone);
        localStorage.setItem('portal_theme', driver.themePreference);
        applyTheme(driver.themePreference);
        const uiTheme = adoptUiTheme(driver.uiTheme);
        void loadLanguage(driver.language);
        set({
          driver,
          isAuthenticated: true,
          isHydrating: false,
          theme: driver.themePreference,
          uiTheme,
        });
      })
      .catch((err: unknown) => {
        if (
          err instanceof TypeError ||
          // Too many requests from this network: the session may still be good.
          (err instanceof ApiError && (err.isServerDown || err.status === 429))
        ) {
          set({ apiDown: true, isHydrating: false });
          return;
        }
        set({ driver: null, isAuthenticated: false, isHydrating: false });
      });
  },

  refreshDriver: async () => {
    const before = get().driver;
    if (before == null) return;
    const refresh = ++lastRefresh;
    try {
      const driver = await api.get<Driver>('/v1/portal/auth/me');
      // A profile saved, or a sign-out, meanwhile is newer than this answer.
      if (refresh === lastRefresh && get().driver === before) set({ driver });
    } catch (err) {
      console.warn('The driver could not be loaded again', err);
    }
  },

  retryConnection: () => {
    set({ apiDown: false, isHydrating: true });
    get().hydrate();
  },

  setLanguage: async (lang: string) => {
    localStorage.setItem('portal_language', lang);
    await loadLanguage(lang);
    const driver = get().driver;
    if (driver != null) {
      set({ driver: { ...driver, language: lang } });
      await api.patch('/v1/portal/driver/profile', { language: lang });
    }
  },

  setTimezone: async (tz: string) => {
    localStorage.setItem('portal_timezone', tz);
    const driver = get().driver;
    if (driver != null) {
      set({ driver: { ...driver, timezone: tz } });
      await api.patch('/v1/portal/driver/profile', { timezone: tz });
    }
  },

  setTheme: async (theme: Theme) => {
    localStorage.setItem('portal_theme', theme);
    applyTheme(theme);
    set({ theme });
    const driver = get().driver;
    if (driver != null) {
      set({ driver: { ...driver, themePreference: theme } });
      await api.patch('/v1/portal/driver/profile', { themePreference: theme });
    }
  },

  setUiTheme: async (uiTheme: UiTheme) => {
    localStorage.setItem('portal_ui_theme', uiTheme);
    applyUiTheme(uiTheme);
    set({ uiTheme });
    const driver = get().driver;
    if (driver != null) {
      set({ driver: { ...driver, uiTheme } });
      await api.patch('/v1/portal/driver/profile', { uiTheme });
    }
  },

  setDistanceUnit: async (unit: 'miles' | 'km') => {
    localStorage.setItem('portal_distance_unit', unit);
    const driver = get().driver;
    if (driver != null) {
      set({ driver: { ...driver, distanceUnit: unit } });
      await api.patch('/v1/portal/driver/profile', { distanceUnit: unit });
    }
  },

  /**
   * Apply preference locally only (localStorage + loadLanguage/applyTheme +
   * Zustand state). Use after a bulk PATCH /v1/portal/driver/profile that
   * already persisted the values, so the client-side side effects can run
   * without making a redundant single-field round-trip.
   */
  applyLanguageLocal: async (lang: string) => {
    localStorage.setItem('portal_language', lang);
    await loadLanguage(lang);
    const driver = get().driver;
    if (driver != null) set({ driver: { ...driver, language: lang } });
  },
  applyTimezoneLocal: (tz: string) => {
    localStorage.setItem('portal_timezone', tz);
    const driver = get().driver;
    if (driver != null) set({ driver: { ...driver, timezone: tz } });
  },
  applyThemeLocal: (theme: Theme) => {
    localStorage.setItem('portal_theme', theme);
    applyTheme(theme);
    set({ theme });
    const driver = get().driver;
    if (driver != null) set({ driver: { ...driver, themePreference: theme } });
  },
  applyUiThemeLocal: (uiTheme: UiTheme) => {
    localStorage.setItem('portal_ui_theme', uiTheme);
    applyUiTheme(uiTheme);
    set({ uiTheme });
    const driver = get().driver;
    if (driver != null) set({ driver: { ...driver, uiTheme } });
  },
  applyDistanceUnitLocal: (unit: 'miles' | 'km') => {
    localStorage.setItem('portal_distance_unit', unit);
    const driver = get().driver;
    if (driver != null) set({ driver: { ...driver, distanceUnit: unit } });
  },
}));

// Requests name the account of this tab, and other tabs learn of a sign-in or sign-out.
useAuth.subscribe((state) => {
  pageAccount.set(state.driver?.id ?? null);
});
