// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  isLoopbackPortalUrl,
  normalizePortalUrl,
  portalUrlAllowed,
  PORTAL_URL_MAX_LENGTH,
} from '../portal-url.js';

describe('normalizePortalUrl', () => {
  it.each([
    ['https://portal.example.com', 'https://portal.example.com'],
    ['  https://portal.example.com/  ', 'https://portal.example.com'],
    ['https://Portal.Example.com:8443///', 'https://portal.example.com:8443'],
    ['http://192.168.1.10:7101', 'http://192.168.1.10:7101'],
    ['https://example.com/portal/', 'https://example.com/portal'],
    ['https://example.com:443/', 'https://example.com'],
  ])('stores %j as %j', (input, stored) => {
    expect(normalizePortalUrl(input)).toBe(stored);
  });

  it('keeps an empty value empty, so links fall back to PORTAL_URL', () => {
    expect(normalizePortalUrl('')).toBe('');
    expect(normalizePortalUrl('   ')).toBe('');
  });

  it.each([
    ['ftp://portal.example.com'],
    ['javascript:alert(1)'],
    ['portal.example.com'],
    ['/portal'],
    ['https://portal.example.com/?a=1'],
    ['https://portal.example.com?'],
    ['https://portal.example.com/#top'],
    ['https://portal.example.com#'],
    ['https://user:pw@portal.example.com'],
    ['https://user@portal.example.com'],
  ])('refuses %j', (input) => {
    expect(normalizePortalUrl(input)).toBeNull();
  });

  it('refuses a value that is not a string and one over the length limit', () => {
    expect(normalizePortalUrl(null)).toBeNull();
    expect(normalizePortalUrl(42)).toBeNull();
    expect(normalizePortalUrl(`https://e.com/${'a'.repeat(PORTAL_URL_MAX_LENGTH)}`)).toBeNull();
  });
});

describe('https only in production', () => {
  const prod = { httpsOnly: true };

  it('keeps https and an http loopback host', () => {
    expect(normalizePortalUrl('https://portal.example.com/', prod)).toBe(
      'https://portal.example.com',
    );
    expect(normalizePortalUrl('http://localhost:7101', prod)).toBe('http://localhost:7101');
    expect(normalizePortalUrl('http://127.0.0.1:7101', prod)).toBe('http://127.0.0.1:7101');
    expect(normalizePortalUrl('http://[::1]:7101', prod)).toBe('http://[::1]:7101');
    expect(normalizePortalUrl('', prod)).toBe('');
  });

  it('refuses http on any other host', () => {
    expect(normalizePortalUrl('http://portal.example.com', prod)).toBeNull();
    expect(normalizePortalUrl('http://192.168.1.10:7101', prod)).toBeNull();
    expect(portalUrlAllowed('http://portal.example.com', prod)).toBe(false);
  });

  it('allows http outside production', () => {
    expect(normalizePortalUrl('http://portal.example.com')).toBe('http://portal.example.com');
    expect(portalUrlAllowed('http://portal.example.com')).toBe(true);
  });
});

describe('isLoopbackPortalUrl', () => {
  it.each([
    ['http://localhost:7101', true],
    ['http://LOCALHOST', true],
    ['http://portal.localhost', true],
    ['http://127.0.0.1:7101', true],
    ['http://127.10.0.5', true],
    ['http://[::1]:7101', true],
    ['https://portal.example.com', false],
    ['http://192.168.1.10:7101', false],
    ['https://localhost.example.com', false],
    ['not a url', false],
  ])('%j is loopback: %j', (input, expected) => {
    expect(isLoopbackPortalUrl(input)).toBe(expected);
  });
});
