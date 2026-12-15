// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';

const held = new Set<string>();
vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn((_req: unknown, permission: string) =>
    Promise.resolve(held.has(permission)),
  ),
}));

const {
  settingKeyWritePermission,
  settingKeyReadPermission,
  requireSettingKeyWritePermission,
  settingKeyReadFilter,
} = await import('../lib/setting-key-permissions.js');

function fakeReply(): FastifyReply & { captured: { status: number; body: unknown } | null } {
  const reply = {
    captured: null as { status: number; body: unknown } | null,
    status(code: number) {
      return {
        send: (body: unknown) => {
          reply.captured = { status: code, body };
          return Promise.resolve();
        },
      };
    },
  };
  return reply as unknown as FastifyReply & { captured: { status: number; body: unknown } | null };
}

const request = {} as FastifyRequest;

describe('setting key permissions', () => {
  beforeEach(() => {
    held.clear();
  });

  it('needs settings.ai:write for every AI key family', () => {
    for (const key of [
      'ai.anthropic.apiKeyEnc',
      'ai.budget.monthlyTokens',
      'chatbotAi.enabled',
      'supportAi.systemPrompt',
      'opsAi.enabled',
      'driverAi.enabled',
      'aiInsights.primaryLanguage',
      'aiWorkers.enabled',
    ]) {
      expect(settingKeyWritePermission(key)).toBe('settings.ai:write');
    }
  });

  it('needs settings.integrations:write for the bus depot switch', () => {
    expect(settingKeyWritePermission('vdv463.enabled')).toBe('settings.integrations:write');
  });

  it('needs nothing more for other keys', () => {
    for (const key of ['company.name', 'reservation.enabled', 'aiX.enabled', 'vdv463.other']) {
      expect(settingKeyWritePermission(key)).toBeNull();
    }
  });

  it('needs settings.ai:read to read an AI secret, nothing for other AI keys', () => {
    expect(settingKeyReadPermission('ai.openai.apiKeyEnc')).toBe('settings.ai:read');
    expect(settingKeyReadPermission('ai.openai.baseUrl')).toBeNull();
    expect(settingKeyReadPermission('smtp.passwordEnc')).toBeNull();
  });

  it('refuses an AI key write without settings.ai:write with 403', async () => {
    held.add('settings.system:write');
    const reply = fakeReply();
    expect(await requireSettingKeyWritePermission(request, reply, 'chatbotAi.enabled')).toBe(false);
    expect(reply.captured).toEqual({
      status: 403,
      body: {
        error: 'Writing chatbotAi.enabled needs settings.ai:write',
        code: 'INSUFFICIENT_PERMISSIONS',
      },
    });
  });

  it('allows an AI key write with settings.ai:write', async () => {
    held.add('settings.ai:write');
    const reply = fakeReply();
    expect(await requireSettingKeyWritePermission(request, reply, 'ai.openai.apiKeyEnc')).toBe(
      true,
    );
    expect(reply.captured).toBeNull();
  });

  it('refuses the bus depot switch without settings.integrations:write', async () => {
    held.add('settings.ai:write');
    const reply = fakeReply();
    expect(await requireSettingKeyWritePermission(request, reply, 'vdv463.enabled')).toBe(false);
    expect(reply.captured?.status).toBe(403);
  });

  it('allows other keys without a further permission', async () => {
    const reply = fakeReply();
    expect(await requireSettingKeyWritePermission(request, reply, 'company.name')).toBe(true);
    expect(reply.captured).toBeNull();
  });

  it('hides the AI secrets from a reader without settings.ai:read', async () => {
    const mayRead = await settingKeyReadFilter(request);
    expect(mayRead('ai.anthropic.apiKeyEnc')).toBe(false);
    expect(mayRead('ai.anthropic.baseUrl')).toBe(true);
    expect(mayRead('smtp.passwordEnc')).toBe(true);
  });

  it('shows the AI secrets to a reader with settings.ai:read', async () => {
    held.add('settings.ai:read');
    const mayRead = await settingKeyReadFilter(request);
    expect(mayRead('ai.anthropic.apiKeyEnc')).toBe(true);
  });
});
