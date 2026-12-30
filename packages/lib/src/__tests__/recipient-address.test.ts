// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  shownRecipientOf,
  storedRecipientOf,
  webAddressHasSignIn,
  webCallErrorOf,
} from '../recipient-address.js';

describe('shownRecipientOf', () => {
  it.each([
    ['https://hook.test/T0/secret771', 'hook.test'],
    ['https://user:secret771@hook.test:8443/a?key=secret771#secret771', 'hook.test'],
    ['HTTP://hook.test?key=secret771', 'hook.test'],
    [' https://hook.test/secret771', 'hook.test'],
    ['https://a@secret771@hook.test/x', 'hook.test'],
    ['https://[2001:db8::1]:8443/secret771', '[2001:db8::1]'],
    ['hook.test/secret771', ''],
    ['', ''],
  ])('shows of the web call %s only the host', (address, host) => {
    expect(shownRecipientOf('webhook', address)).toBe(host);
  });

  it('hides a web address also when the channel is unknown or another', () => {
    expect(shownRecipientOf(null, 'https://hook.test/secret771')).toBe('hook.test');
    expect(shownRecipientOf('email', 'https://hook.test/secret771')).toBe('hook.test');
  });

  it('keeps every other recipient', () => {
    for (const recipient of ['ops@test.com', '+4915112345678', ''])
      expect(shownRecipientOf('email', recipient)).toBe(recipient);
  });
});

describe('storedRecipientOf', () => {
  it.each([
    ['webhook', 'https://hook.test/secret771', 'hook.test'],
    // Shortened before: it stays.
    ['webhook', 'hook.test', 'hook.test'],
    [null, 'hook.test', 'hook.test'],
    [null, 'https://user:secret771@hook.test/x', 'hook.test'],
    // No web address by its look, but the receiver of a call all the same.
    ['webhook', 'https:\\\\hook.test\\secret771', ''],
    [null, 'https:\\\\hook.test\\secret771', ''],
    [null, 'hook.test/secret771', ''],
    [null, 'ops@test.com', 'ops@test.com'],
    ['email', 'ops@test.com', 'ops@test.com'],
    ['sms', '+4915112345678', '+4915112345678'],
    [null, '', ''],
  ])('channel %s, %s: %s', (channel, stored, shown) => {
    expect(storedRecipientOf(channel, stored)).toBe(shown);
  });
});

describe('webAddressHasSignIn', () => {
  it.each([
    ['https://user:pass@hook.test/x', true],
    ['https://user@hook.test', true],
    ['https:\\\\user:pass@hook.test', true],
    ['https://hook.test/a@b?to=c@d', false],
    ['ops@test.com', false],
    ['', false],
  ])('%s: %s', (address, expected) => {
    expect(webAddressHasSignIn(address)).toBe(expected);
  });
});

describe('webCallErrorOf', () => {
  it('names the error and the code of its cause, never a message', () => {
    const cause = Object.assign(new Error('connect https://hook.test/secret771'), {
      code: 'ECONNREFUSED',
    });
    const error = new TypeError('fetch https://hook.test/secret771 failed', { cause });
    expect(webCallErrorOf(error)).toEqual({ error: 'TypeError', code: 'ECONNREFUSED' });
    expect(webCallErrorOf('text')).toEqual({ error: 'Error', code: null });
    expect(webCallErrorOf(null)).toEqual({ error: 'Error', code: null });
  });
});
