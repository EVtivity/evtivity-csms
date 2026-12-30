// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize, selfService } from '../middleware/rbac.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { PROMPT_LANGUAGES, promptLanguage } from '@evtivity/ai/prompt';
import { buildAiDefaults } from '../services/ai/surfaces/defaults.js';

// Settings > AI is company-wide: a site-restricted user gets the same 404 as
// the other AI settings (features/site-access-control.md).
const settingNotFound = { error: 'Setting not found', code: 'SETTING_NOT_FOUND' } as const;

const defaultsQuery = z.object({
  language: z
    .enum(PROMPT_LANGUAGES)
    .optional()
    .describe('CSMS language of the built-in prompts (en, de, es, zh, zh-TW); default en'),
});

const surfaceDefaults = z
  .object({
    prompt: z.string().describe('Built-in system prompt, used when no custom prompt is saved'),
    fixedRules: z
      .string()
      .describe('Rules always added to the system prompt; they cannot be changed or removed'),
  })
  .loose();

const modelOption = z
  .object({
    id: z.string().describe('Model id to enter in the model setting'),
    name: z.string().describe('Display name'),
    vision: z.boolean().describe('Whether the model reads image attachments'),
    pdf: z.boolean().describe('Whether the model reads PDF attachments'),
  })
  .loose();

const providerModels = z
  .object({
    id: z.string().describe('Provider id (anthropic, openai, gemini, deepseek)'),
    defaultModel: z.string().describe("The provider's default model"),
    defaultModels: z
      .object({
        chatbot: z.string().describe('AI assistant'),
        support: z.string().describe('Support case drafts'),
        ops: z.string().describe('Automatic insights and background workers'),
        driver: z.string().describe('Driver support'),
      })
      .describe('Model each part of the AI uses when its model setting is empty'),
    modelsDocsUrl: z.string().describe("The provider's official page listing its model ids"),
    models: z.array(modelOption).describe('Models known to this release'),
  })
  .loose();

const aiDefaultsResponse = z
  .object({
    language: z.enum(PROMPT_LANGUAGES).describe('Language of the returned prompts'),
    chatbot: surfaceDefaults.describe('AI assistant (chatbot) defaults'),
    support: surfaceDefaults.describe('Support case AI draft defaults'),
    ops: surfaceDefaults.describe(
      'System-initiated AI defaults (automatic insights, background workers): the built-in opsAi prompt',
    ),
    driver: surfaceDefaults.describe(
      'Driver support defaults (portal and mobile app): the built-in driverAi prompt and the rules always added',
    ),
    providers: z.array(providerModels).describe('Known models per provider'),
  })
  .loose();

/**
 * Built-in AI defaults: system prompts, the fixed rules and the model
 * registry. Settings > AI reads the settings route; the profile AI cards,
 * open to every signed-in user, read the `users/me` one.
 */
export function aiDefaultsRoutes(app: FastifyInstance): void {
  app.get(
    '/settings/ai/defaults',
    {
      onRequest: [authorize('settings.ai:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get the built-in AI prompts and models',
        operationId: 'getAiDefaults',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(defaultsQuery),
        response: {
          200: itemResponse(aiDefaultsResponse),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const { language } = request.query as z.infer<typeof defaultsQuery>;
      return buildAiDefaults(promptLanguage(language));
    },
  );

  app.get(
    '/users/me/ai-defaults',
    {
      onRequest: [selfService({ allowApiKey: true, fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Get the built-in AI prompts and models for personal AI configuration',
        operationId: 'getMyAiDefaults',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(defaultsQuery),
        response: { 200: itemResponse(aiDefaultsResponse) },
      },
    },
    (request) => {
      const { language } = request.query as z.infer<typeof defaultsQuery>;
      return buildAiDefaults(promptLanguage(language));
    },
  );
}
