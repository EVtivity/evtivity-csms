// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The longest wait for Google to load and to answer with a token. */
export const RECAPTCHA_TIMEOUT_MS = 15_000;

/**
 * No token could be made: `unavailable` is a script that did not load or answer (a blocked
 * network, an ad blocker), `refused` a Site Key Google does not accept for this page.
 */
export class RecaptchaError extends Error {
  constructor(
    readonly reason: 'unavailable' | 'refused',
    options?: ErrorOptions,
  ) {
    super(`reCAPTCHA ${reason}`, options);
    this.name = 'RecaptchaError';
  }
}

interface Grecaptcha {
  ready: (cb: () => void) => void;
  /** The Site Key the script was loaded with, or the id of a rendered widget. */
  execute: (target: string | number, opts: { action: string }) => PromiseLike<string>;
  render: (
    container: HTMLElement,
    opts: { sitekey: string; badge: 'inline'; size: 'invisible' },
  ) => number;
}

/** The Site Key the script was loaded with, null until it loaded. */
let scriptKey: string | null = null;
/** The widgets of further Site Keys: Google loads its script once per page. */
const widgets = new Map<string, number>();
let badgeHidden = false;

function hideBadge(): void {
  if (badgeHidden) return;
  badgeHidden = true;
  const style = document.createElement('style');
  style.textContent = '.grecaptcha-badge { visibility: hidden !important; }';
  document.head.appendChild(style);
}

export function loadRecaptchaScript(siteKey: string): Promise<void> {
  if (scriptKey != null) {
    hideBadge();
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(siteKey)}`;
    script.async = true;
    script.onload = () => {
      scriptKey = siteKey;
      hideBadge();
      resolve();
    };
    script.onerror = () => {
      reject(new RecaptchaError('unavailable'));
    };
    document.head.appendChild(script);
  });
}

function executeTarget(grecaptcha: Grecaptcha, siteKey: string): string | number {
  if (siteKey === scriptKey) return siteKey;
  let widget = widgets.get(siteKey);
  if (widget == null) {
    const container = document.createElement('div');
    container.hidden = true;
    document.body.appendChild(container);
    widget = grecaptcha.render(container, { sitekey: siteKey, badge: 'inline', size: 'invisible' });
    widgets.set(siteKey, widget);
  }
  return widget;
}

async function requestToken(siteKey: string, action: string): Promise<string> {
  await loadRecaptchaScript(siteKey);
  const { grecaptcha } = window as unknown as { grecaptcha?: Grecaptcha };
  if (grecaptcha == null) throw new RecaptchaError('unavailable');
  await new Promise<void>((resolve) => {
    grecaptcha.ready(resolve);
  });
  hideBadge();
  try {
    return await grecaptcha.execute(executeTarget(grecaptcha, siteKey), { action });
  } catch (err) {
    throw new RecaptchaError('refused', { cause: err });
  }
}

/** A token of the action for the Site Key. Fails with a `RecaptchaError`. */
export async function executeRecaptcha(siteKey: string, action: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RecaptchaError('unavailable'));
    }, RECAPTCHA_TIMEOUT_MS);
  });
  try {
    return await Promise.race([requestToken(siteKey, action), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
