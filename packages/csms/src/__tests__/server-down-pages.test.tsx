// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The session of a visitor cannot be read (too many requests from the IP address, the API is
// down): a page that needs a session says so, every other page goes on.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.hoisted(() => {
  vi.stubGlobal('__APP_VERSION__', '0.0.0');
});

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/pages/Login', () => ({ Login: () => <p>Login page</p> }));
vi.mock('@/pages/ResetPassword', () => ({ ResetPassword: () => <p>ResetPassword page</p> }));
vi.mock('@/pages/PrivacyPolicy', () => ({ PrivacyPolicy: () => <p>PrivacyPolicy page</p> }));
vi.mock('@/hooks/use-gtag', () => ({ useGtag: () => undefined }));

afterEach(() => {
  cleanup();
});

/** Loads the app at this path, as a browser does. */
async function openAt(path: string): Promise<void> {
  window.history.pushState({}, '', path);
  vi.resetModules();
  const { useAuth } = await import('@/lib/auth');
  const { App } = await import('../App');
  useAuth.setState({
    apiDown: true,
    isHydrating: false,
    isAuthenticated: false,
    hydrate: () => undefined,
  });
  render(<App />);
}

describe('pages while the session cannot be read', () => {
  it.each([
    ['/login', 'Login page'],
    ['/reset-password', 'ResetPassword page'],
    ['/privacy-policy', 'PrivacyPolicy page'],
  ])('shows %s', async (path, page) => {
    await openAt(path);
    expect(await screen.findByText(page)).toBeTruthy();
    expect(screen.queryByText('errors.serverDown')).toBeNull();
  });

  it('says on a page that needs a session that the server is not reached', async () => {
    await openAt('/');
    expect(await screen.findByText('errors.serverDown')).toBeTruthy();
  });
});
