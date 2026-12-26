// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FastifyReply } from 'fastify';

const { getRecaptchaConfigMock, decryptStringMock, verifyRecaptchaMock } = vi.hoisted(() => ({
  getRecaptchaConfigMock: vi.fn(),
  decryptStringMock: vi.fn(),
  verifyRecaptchaMock: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  getRecaptchaConfig: getRecaptchaConfigMock,
}));

vi.mock('@evtivity/lib', () => ({
  decryptSettingOrNull: (stored: unknown, passphrase: string) =>
    typeof stored === 'string' && stored !== ''
      ? (decryptStringMock(stored, passphrase) as string)
      : null,
  verifyRecaptcha: verifyRecaptchaMock,
}));

vi.mock('../lib/config.js', () => ({
  config: {
    SETTINGS_ENCRYPTION_KEY: 'test-key',
    CSMS_URL: 'https://csms.example.com',
    RECAPTCHA_DISABLED: false,
  },
}));

import type { FastifyBaseLogger } from 'fastify';
import { config } from '../lib/config.js';
import {
  checkRecaptcha,
  checkRecaptchaSettings,
  recaptchaInEffect,
  warnRecaptchaDisabled,
} from '../lib/recaptcha-check.js';

function makeReply(): {
  reply: FastifyReply;
  send: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
} {
  const send = vi.fn(async () => undefined);
  const status = vi.fn(() => ({ send }));
  const reply = { status } as unknown as FastifyReply;
  return { reply, send, status };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('checkRecaptcha', () => {
  it('returns true without sending when reCAPTCHA is disabled (config null)', async () => {
    getRecaptchaConfigMock.mockResolvedValue(null);
    const { reply, status } = makeReply();

    const result = await checkRecaptcha('any-token', reply, 'login');

    expect(result).toBe(true);
    expect(status).not.toHaveBeenCalled();
    expect(verifyRecaptchaMock).not.toHaveBeenCalled();
  });

  it('returns false with 400 RECAPTCHA_REQUIRED when token is undefined', async () => {
    getRecaptchaConfigMock.mockResolvedValue({ secretKeyEnc: 'enc', threshold: 0.5 });
    const { reply, send, status } = makeReply();

    const result = await checkRecaptcha(undefined, reply, 'login');

    expect(result).toBe(false);
    expect(status).toHaveBeenCalledWith(400);
    expect(send).toHaveBeenCalledWith({
      error: 'reCAPTCHA token is required',
      code: 'RECAPTCHA_REQUIRED',
    });
  });

  it('returns false with 400 RECAPTCHA_REQUIRED when token is an empty string', async () => {
    getRecaptchaConfigMock.mockResolvedValue({ secretKeyEnc: 'enc', threshold: 0.5 });
    const { reply, send, status } = makeReply();

    const result = await checkRecaptcha('', reply, 'login');

    expect(result).toBe(false);
    expect(status).toHaveBeenCalledWith(400);
    expect(send).toHaveBeenCalledWith({
      error: 'reCAPTCHA token is required',
      code: 'RECAPTCHA_REQUIRED',
    });
  });

  it('returns false with 403 RECAPTCHA_FAILED when verification fails', async () => {
    getRecaptchaConfigMock.mockResolvedValue({ secretKeyEnc: 'enc', threshold: 0.5 });
    decryptStringMock.mockReturnValue('secret-key');
    verifyRecaptchaMock.mockResolvedValue({ success: false });
    const { reply, send, status } = makeReply();

    const result = await checkRecaptcha('token', reply, 'login');

    expect(result).toBe(false);
    expect(decryptStringMock).toHaveBeenCalledWith('enc', 'test-key');
    expect(verifyRecaptchaMock).toHaveBeenCalledWith('token', 'secret-key', 0.5, {
      action: 'login',
      hostnames: expect.any(Array),
    });
    expect(status).toHaveBeenCalledWith(403);
    expect(send).toHaveBeenCalledWith({
      error: 'reCAPTCHA verification failed',
      code: 'RECAPTCHA_FAILED',
    });
  });

  it('returns true when verification succeeds', async () => {
    getRecaptchaConfigMock.mockResolvedValue({ secretKeyEnc: 'enc', threshold: 0.7 });
    decryptStringMock.mockReturnValue('secret-key');
    verifyRecaptchaMock.mockResolvedValue({ success: true, score: 0.9 });
    const { reply, status } = makeReply();

    const result = await checkRecaptcha('good-token', reply, 'login');

    expect(result).toBe(true);
    expect(verifyRecaptchaMock).toHaveBeenCalledWith('good-token', 'secret-key', 0.7, {
      action: 'login',
      hostnames: expect.any(Array),
    });
    expect(status).not.toHaveBeenCalled();
  });

  it('throws a clear error when enabled with an empty secret key', async () => {
    getRecaptchaConfigMock.mockResolvedValue({ secretKeyEnc: '', threshold: 0.5 });
    const { reply } = makeReply();

    await expect(checkRecaptcha('token', reply, 'login')).rejects.toThrow(
      'reCAPTCHA is enabled but security.recaptcha.secretKeyEnc is not set',
    );
    expect(decryptStringMock).not.toHaveBeenCalled();
    expect(verifyRecaptchaMock).not.toHaveBeenCalled();
  });
});

describe('RECAPTCHA_DISABLED', () => {
  it('switches reCAPTCHA off for every sign-in, without a read of the settings', async () => {
    getRecaptchaConfigMock.mockResolvedValue({ secretKeyEnc: 'enc', threshold: 0.5 });
    config.RECAPTCHA_DISABLED = true;
    try {
      const { reply, status } = makeReply();
      expect(await recaptchaInEffect()).toBeNull();
      expect(await checkRecaptcha(undefined, reply, 'login')).toBe(true);
      expect(status).not.toHaveBeenCalled();
    } finally {
      config.RECAPTCHA_DISABLED = false;
    }
    expect(await recaptchaInEffect()).not.toBeNull();
  });
});

describe('checkRecaptchaSettings', () => {
  const warn = vi.fn();
  const log = { warn } as unknown as FastifyBaseLogger;
  const passed = { success: true, score: 0.9, action: 'settings_check' };

  it('passes a verified token of the settings check', async () => {
    verifyRecaptchaMock.mockResolvedValue(passed);
    expect(await checkRecaptchaSettings('token', 'secret', 0.5, log)).toBeNull();
    expect(verifyRecaptchaMock).toHaveBeenCalledWith('token', 'secret', 0.5, {
      action: 'settings_check',
      hostnames: expect.arrayContaining(['csms.example.com']),
    });
  });

  it.each([
    [{ errorCodes: ['HTTP 503'] }, { reason: 'unreachable' }],
    [{ errorCodes: ['missing-input-secret'] }, { reason: 'secret_key' }],
    [{ errorCodes: ['timeout-or-duplicate'] }, { reason: 'keys' }],
    [{ action: 'login', hostname: 'csms.example.com' }, { reason: 'keys' }],
    [{ hostname: '10.0.0.5' }, { reason: 'web_address', hostname: '10.0.0.5' }],
    [
      { hostname: 'csms.example.com', score: 0.1 },
      { reason: 'score', score: 0.1 },
    ],
  ])('names the reason of %j', async (answer, problem) => {
    verifyRecaptchaMock.mockResolvedValue({ ...passed, success: false, ...answer });
    expect(await checkRecaptchaSettings('token', 'secret', 0.5, log)).toEqual(problem);
  });

  it('says that Google is not reachable from the server', async () => {
    verifyRecaptchaMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await checkRecaptchaSettings('token', 'secret', 0.5, log)).toEqual({
      reason: 'unreachable',
    });
    expect(warn).toHaveBeenCalled();
  });
});

describe('warnRecaptchaDisabled', () => {
  it('says at the start that reCAPTCHA is off, only while the variable is set', () => {
    const warn = vi.fn();
    warnRecaptchaDisabled({ warn });
    expect(warn).not.toHaveBeenCalled();
    config.RECAPTCHA_DISABLED = true;
    try {
      warnRecaptchaDisabled({ warn });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('RECAPTCHA_DISABLED'));
    } finally {
      config.RECAPTCHA_DISABLED = false;
    }
  });
});
