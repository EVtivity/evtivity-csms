// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';
import { isAiSettingKey } from '@evtivity/lib';
import { requestHasPermission } from '../middleware/rbac.js';
import { isEncryptedAtRest } from './settings-crypto.js';

/**
 * Per-key permissions of the generic settings routes (`GET`, `PATCH`, `PUT`
 * and `DELETE /v1/settings/:key`, `GET /v1/settings`), checked on top of the
 * route permission `settings.system:read` or `:write` and all-site access.
 * The AI keys are the
 * families of `AI_SETTING_KEY_PREFIXES` (`isAiSettingKey`): `ai.*`,
 * `chatbotAi.*`, `supportAi.*`, `opsAi.*`, `driverAi.*`, `aiInsights.*` and
 * `aiWorkers.*`. The bus depot interface switch is an integration.
 */
const INTEGRATION_WRITE_KEYS: ReadonlySet<string> = new Set(['vdv463.enabled']);

/** The permission a write of this key needs beyond `settings.system:write`, or null. */
export function settingKeyWritePermission(key: string): string | null {
  if (isAiSettingKey(key)) return 'settings.ai:write';
  if (INTEGRATION_WRITE_KEYS.has(key)) return 'settings.integrations:write';
  return null;
}

/**
 * The permission a read of this key needs beyond `settings.system:read`, or
 * null: the AI provider keys (`ai.<provider>.apiKeyEnc` and every other AI
 * `*Enc` key) read in plaintext only with `settings.ai:read`.
 */
export function settingKeyReadPermission(key: string): string | null {
  if (isAiSettingKey(key) && isEncryptedAtRest(key)) return 'settings.ai:read';
  return null;
}

/**
 * Answers 403 INSUFFICIENT_PERMISSIONS and returns false when the request
 * lacks the per-key write permission. Call after all-site access is checked.
 */
export async function requireSettingKeyWritePermission(
  request: FastifyRequest,
  reply: FastifyReply,
  key: string,
): Promise<boolean> {
  const permission = settingKeyWritePermission(key);
  if (permission == null || (await requestHasPermission(request, permission))) return true;
  await reply.status(403).send({
    error: `Writing ${key} needs ${permission}`,
    code: 'INSUFFICIENT_PERMISSIONS',
  });
  return false;
}

/**
 * Returns a filter that says whether the request may read a key, resolving
 * each extra permission once per request.
 */
export async function settingKeyReadFilter(
  request: FastifyRequest,
): Promise<(key: string) => boolean> {
  const canReadAiSecrets = await requestHasPermission(request, 'settings.ai:read');
  return (key) => {
    const permission = settingKeyReadPermission(key);
    return permission == null || (permission === 'settings.ai:read' && canReadAiSecrets);
  };
}
