// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// reCAPTCHA v3 on the sign-in pages: the script is loaded once per page with
// the site key, the badge is hidden once, and a token is asked for the action.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Grecaptcha = {
  ready: (cb: () => void) => void;
  execute: (key: string, opts: { action: string }) => Promise<string>;
};

async function load(): Promise<typeof import('../recaptcha')> {
  vi.resetModules();
  return import('../recaptcha');
}

function scripts(): HTMLScriptElement[] {
  return [...document.head.querySelectorAll('script')];
}

/** Settles the script tag the loader added: loaded or failed. */
function finish(ok: boolean): void {
  const s = scripts().at(-1);
  if (s == null) throw new Error('no script');
  if (ok) s.onload?.(new Event('load'));
  else s.onerror?.(new Event('error'));
}

let execute: ReturnType<typeof vi.fn>;

beforeEach(() => {
  document.head.replaceChildren();
  execute = vi.fn(() => Promise.resolve('token-1'));
  (window as unknown as { grecaptcha: Grecaptcha }).grecaptcha = {
    ready: (cb) => {
      cb();
    },
    execute: execute as unknown as Grecaptcha['execute'],
  };
});

afterEach(() => {
  delete (window as unknown as { grecaptcha?: Grecaptcha }).grecaptcha;
});

describe('executeRecaptcha', () => {
  it('loads the script with the site key, then returns the token for the action', async () => {
    const { executeRecaptcha } = await load();
    const pending = executeRecaptcha('site-key', 'login');
    const [script] = scripts();
    expect(script?.src).toBe('https://www.google.com/recaptcha/api.js?render=site-key');
    expect(script?.async).toBe(true);
    finish(true);
    await expect(pending).resolves.toBe('token-1');
    expect(execute).toHaveBeenCalledWith('site-key', { action: 'login' });
    // The badge is hidden by one style rule.
    const styles = [...document.head.querySelectorAll('style')];
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toContain('.grecaptcha-badge');
  });

  it('loads the script once and hides the badge once for later tokens', async () => {
    const { executeRecaptcha } = await load();
    const first = executeRecaptcha('site-key', 'login');
    finish(true);
    await first;
    await expect(executeRecaptcha('site-key', 'forgot_password')).resolves.toBe('token-1');
    expect(scripts()).toHaveLength(1);
    expect(document.head.querySelectorAll('style')).toHaveLength(1);
    expect(execute).toHaveBeenLastCalledWith('site-key', { action: 'forgot_password' });
  });

  it('fails when the script does not load, and tries again on the next call', async () => {
    const { executeRecaptcha } = await load();
    const failed = executeRecaptcha('site-key', 'login');
    finish(false);
    await expect(failed).rejects.toMatchObject({ reason: 'unavailable' });
    expect(execute).not.toHaveBeenCalled();
    const retry = executeRecaptcha('site-key', 'login');
    expect(scripts()).toHaveLength(2);
    finish(true);
    await expect(retry).resolves.toBe('token-1');
  });

  it('passes on a refused token request', async () => {
    execute.mockRejectedValueOnce(new Error('invalid site key'));
    const { executeRecaptcha } = await load();
    const pending = executeRecaptcha('bad-key', 'login');
    finish(true);
    await expect(pending).rejects.toMatchObject({ reason: 'refused' });
  });

  it('uses a widget for another site key: Google loads its script once per page', async () => {
    const render = vi.fn(() => 7);
    Object.assign((window as unknown as { grecaptcha: object }).grecaptcha, { render });
    const { executeRecaptcha } = await load();
    const first = executeRecaptcha('site-key', 'login');
    finish(true);
    await first;
    await expect(executeRecaptcha('typed-key', 'settings_check')).resolves.toBe('token-1');
    await executeRecaptcha('typed-key', 'settings_check');
    expect(scripts()).toHaveLength(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(expect.any(HTMLElement), {
      sitekey: 'typed-key',
      badge: 'inline',
      size: 'invisible',
    });
    expect(execute).toHaveBeenLastCalledWith(7, { action: 'settings_check' });
  });

  it('gives up when Google never answers', async () => {
    vi.useFakeTimers();
    try {
      execute.mockReturnValue(new Promise(() => undefined));
      const { executeRecaptcha, RECAPTCHA_TIMEOUT_MS } = await load();
      const pending = expect(executeRecaptcha('site-key', 'login')).rejects.toMatchObject({
        reason: 'unavailable',
      });
      finish(true);
      await vi.advanceTimersByTimeAsync(RECAPTCHA_TIMEOUT_MS);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
});
