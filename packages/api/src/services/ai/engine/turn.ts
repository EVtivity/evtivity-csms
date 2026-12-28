// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * One AI turn from a route's point of view: build the prompt and toolset,
 * run the loop with persistence and tool execution wired in, and stream the
 * events. The routes check auth, scope, configuration and limits first and
 * hold the conversation's turn lease around these calls.
 */

import { aiProviderGate, dispatchAiBudgetNotices } from '@evtivity/services/ai-alerts';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { checkAiBudgets, db, users, getCompanyCurrency, recordAiUsage } from '@evtivity/database';
import { generateId } from '@evtivity/lib';
import { aiUsageCostMicros } from '@evtivity/lib/pricing-engine';
import { AI_STREAM_PROTOCOL_VERSION } from '@evtivity/lib/ai-stream';
import type { AiEventStream, AiMessage, AiSystemBlock, AiUsage } from '@evtivity/ai/core';
import { getModelEntry, getProviderEntry } from '@evtivity/ai/core';
import {
  appendMessage,
  completeToolCall,
  createPendingAction,
  interruptConfirmedAction,
  listMessages,
  recordToolCall,
  replaceToolResult,
  setTitleIfEmpty,
  supersedePendingActions,
  toAiMessages,
} from '../conversation.service.js';
import type {
  AiConversationRow,
  AiPendingActionRow,
  AuditActorFields,
} from '../conversation.service.js';
import type { AiSurfaceConfig } from '../surfaces/config.js';
import { chatbotToolset, routerCategories, supportToolset } from '../surfaces/toolsets.js';
import type { SupportCaseContext } from '../surfaces/toolsets.js';
import { AI_TOOL_CATALOG, AI_TOOL_CATEGORIES } from '../tools/catalog.js';
import { buildToolRequest, createToolset, prepareToolCall, runToolCall } from '../tools/execute.js';
import type { AiToolRefusal, Toolset, ToolsetEntry } from '../tools/execute.js';
import type { AiCatalogTool } from '../tools/catalog-types.js';
import { surfaceOffers, toolPolicy } from '../tools/policy.js';
import { redactToolValue } from '@evtivity/ai/redact';
import { confirmationArguments } from './confirm-args.js';
import { IMPACT_ARGUMENT, proposedMaintenanceImpact } from './maintenance-impact.js';
import { checkOcppCommandVersion } from '../tools/ocpp-command-check.js';
import { createAdapterFor } from './providers.js';
import { buildSystemBlocks } from './prompt.js';
import { explainPromptBlock } from './explain-context.js';
import type { ExplainTurnContext } from './explain-context.js';
import { attachmentParts, attachmentResolverFor } from './attachments.js';
import type { ChatAttachment } from '../attachments/chat-attachments.service.js';
import { routeCategories } from './router.js';
import { TURN_DEADLINE_MS, runTurn, turnErrorCode } from './turn-runner.js';
import type { TurnHooks, TurnRunResult } from './turn-runner.js';

export interface TurnContext {
  app: FastifyInstance;
  userId: string;
  /** The caller's Authorization header value; tools run with it. */
  authorization: string;
  /**
   * The caller's access fingerprint (`requestAccessScope`): stored on tool
   * messages, and tool results stored under another one are hidden on replay.
   */
  accessScope: string;
  /**
   * The caller authenticated with an API key: assistant text written under
   * another access is hidden from it on read and replay.
   */
  isApiKey?: boolean | undefined;
  /** Whether the caller holds a permission (API key scope included), as `authorize()` decides. */
  hasPermission: (permission: string) => Promise<boolean>;
  actor: AuditActorFields;
  log: FastifyBaseLogger;
}

const NOT_CONFIRMED_RESULT =
  '{"status":"not_run","note":"The user sent a new message instead of confirming this action. It did not run."}';
const REJECTED_RESULT =
  '{"status":"rejected","note":"The user rejected this action. It did not run. Do not propose it again unless the user asks."}';

async function userPromptContext(
  userId: string,
): Promise<{ userName: string; language: string; currency: string }> {
  const [[user], currency] = await Promise.all([
    db
      .select({ firstName: users.firstName, lastName: users.lastName, language: users.language })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
    getCompanyCurrency(),
  ]);
  return {
    userName: user != null ? `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() : '',
    language: user?.language ?? 'en',
    currency,
  };
}

function cacheKeyFor(surface: string, toolset: Toolset): string {
  return createHash('sha256')
    .update(`${surface}:${toolset.definitions.map((d) => d.name).join(',')}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * Records one model call of a turn in the usage ledger. Fail-open (P9): the
 * call already ran and its answer reached the user, so a failed write is
 * logged and the turn goes on.
 */
async function recordTurnUsage(
  ctx: TurnContext,
  conversation: AiConversationRow,
  siteId: string | null,
  call: {
    messageId: string | null;
    provider: string;
    model: string;
    usage: AiUsage;
    costMicros: number | null;
  },
): Promise<void> {
  try {
    await dispatchAiBudgetNotices(
      await recordAiUsage({
        surface: conversation.surface === 'support' ? 'support' : 'chatbot',
        userId: ctx.userId,
        siteId,
        conversationId: conversation.id,
        aiMessageId: call.messageId,
        provider: call.provider,
        model: call.model,
        usage: call.usage,
        costMicros: call.costMicros,
      }),
    );
  } catch (err) {
    ctx.log.warn(
      { err, conversationId: conversation.id },
      'AI usage ledger write failed, the turn goes on',
    );
  }
}

function hooksFor(
  ctx: TurnContext,
  conversation: AiConversationRow,
  config: AiSurfaceConfig,
  usageSiteId: string | null,
): TurnHooks {
  return {
    recordUsage: (call) =>
      recordTurnUsage(ctx, conversation, usageSiteId, {
        ...call,
        provider: config.provider,
        model: config.model,
      }),
    async checkBudget() {
      const decision = await checkAiBudgets({
        surface: conversation.surface === 'support' ? 'support' : 'chatbot',
        userId: ctx.userId,
        siteId: usageSiteId,
      });
      return decision.allowed ? null : decision.code;
    },
    async saveAssistantMessage(input) {
      await appendMessage({
        id: input.id,
        conversationId: conversation.id,
        role: 'assistant',
        parts: input.parts,
        providerState: input.providerState,
        usage: input.usage,
        costMicros: input.costMicros,
        finishReason: input.finishReason,
        accessScope: ctx.accessScope,
      });
    },
    saveToolCall({ messageId, call, entry, status }) {
      const request = entry !== null ? buildToolRequest(entry.tool, call.arguments) : null;
      return recordToolCall(
        {
          conversationId: conversation.id,
          messageId,
          toolCallId: call.id,
          name: call.name,
          operationId: entry?.tool.operationId ?? null,
          method: entry?.tool.method ?? null,
          path: request?.url ?? null,
          args: redactToolValue(call.arguments, config.surface).value,
          status,
        },
        ctx.actor,
        ctx.log,
      );
    },
    completeToolCall: (rowId, result) => completeToolCall(rowId, result),
    saveToolMessage: (parts) =>
      appendMessage({
        conversationId: conversation.id,
        role: 'tool',
        parts,
        accessScope: ctx.accessScope,
      }),
    runTool: (call, toolCallRowId) =>
      runToolCall(ctx.app, call, ctx.authorization, {
        surface: config.surface,
        userId: ctx.userId,
        via: { channel: 'chat', conversationId: conversation.id, toolCallId: toolCallRowId },
      }),
    async createPendingAction({ toolCallRowId, toolMessageId, call, entry, args: proposed }) {
      // Counted here, never by the model: the card shows it and the confirmed write checks it.
      const impact = await proposedMaintenanceImpact(
        ctx.app,
        ctx.authorization,
        entry.tool.operationId,
        proposed,
      );
      const args = impact == null ? proposed : { ...proposed, [IMPACT_ARGUMENT]: impact };
      const created = await createPendingAction({
        conversationId: conversation.id,
        toolCallRowId,
        toolMessageId,
        toolCallId: call.id,
        operationId: entry.tool.operationId,
        args,
      });
      return {
        ...created,
        ...confirmationArguments(args, config.surface),
        path: buildToolRequest(entry.tool, args).url,
      };
    },
    checkWrite: (call) => checkOcppCommandVersion(ctx, call),
    newMessageId: () => generateId('aiMessage'),
    warn: (err, toolName) => {
      ctx.log.warn({ err, toolName, conversationId: conversation.id }, 'AI tool call failed');
    },
  };
}

interface LoopInput {
  ctx: TurnContext;
  conversation: AiConversationRow;
  config: AiSurfaceConfig;
  stream: AiEventStream;
  system: AiSystemBlock[];
  history: AiMessage[];
  toolset: Toolset;
  maxToolCalls: number;
  priorUsage?: AiUsage;
  firstMessageId: string;
  /** The site the turn's usage is charged to: the case's site for support assist, else null. */
  usageSiteId: string | null;
}

async function runLoop(input: LoopInput): Promise<TurnRunResult> {
  const { config, stream } = input;
  const adapter = createAdapterFor(config);
  const result = await runTurn({
    adapter,
    provider: config.provider,
    model: config.model,
    usageSurface: input.conversation.surface === 'support' ? 'support' : 'chatbot',
    system: input.system,
    history: input.history,
    toolset: input.toolset,
    effort: config.effort,
    cacheKey: cacheKeyFor(config.surface, input.toolset),
    maxToolCalls: input.maxToolCalls,
    deadline: Date.now() + TURN_DEADLINE_MS,
    signal: stream.signal,
    prices: getModelEntry(config.provider, config.model)?.prices ?? null,
    companyCurrency: await getCompanyCurrency(),
    ...(input.priorUsage !== undefined ? { priorUsage: input.priorUsage } : {}),
    firstMessageId: input.firstMessageId,
    resolveAttachment: attachmentResolverFor(input.ctx.userId),
    emit: (event) => {
      stream.send(event);
    },
    hooks: hooksFor(input.ctx, input.conversation, config, input.usageSiteId),
  });
  stream.send({ type: 'done', messageId: result.lastMessageId, finish: result.finish });
  return result;
}

function sendStart(
  stream: AiEventStream,
  conversationId: string,
  messageId: string,
  config: AiSurfaceConfig,
): void {
  stream.send({
    type: 'message_start',
    protocolVersion: AI_STREAM_PROTOCOL_VERSION,
    conversationId,
    messageId,
    provider: config.provider,
    model: config.model,
  });
}

/** Ends a stream that failed before or outside the loop, without leaking the cause. */
export function failStream(stream: AiEventStream, messageId: string, code = 'AI_ERROR'): void {
  stream.send({ type: 'error', code });
  stream.send({ type: 'done', messageId, finish: 'error' });
}

async function routedChatbotToolset(
  ctx: TurnContext,
  conversation: AiConversationRow,
  config: AiSurfaceConfig,
  history: readonly AiMessage[],
  signal: AbortSignal,
): Promise<{ toolset: Toolset; usage: AiUsage | undefined }> {
  const userTexts = history
    .filter((m) => m.role === 'user')
    .map((m) =>
      m.parts
        .map((p) => (p.type === 'text' ? p.text : ''))
        .join(' ')
        .trim(),
    )
    .filter((t) => t !== '');
  const message = userTexts[userTexts.length - 1] ?? '';
  const routerModel = getProviderEntry(config.provider).routerModel;
  const routed = await routeCategories({
    adapter: createAdapterFor(config),
    model: routerModel,
    categories: routerCategories(AI_TOOL_CATEGORIES),
    message,
    recentUserMessages: userTexts.slice(-4, -1),
    signal,
  });
  // The router call is a model call of its own: one ledger row, at the router model's prices.
  if (routed.called) {
    const prices = getModelEntry(config.provider, routerModel)?.prices ?? null;
    await recordTurnUsage(ctx, conversation, null, {
      messageId: null,
      provider: config.provider,
      model: routerModel,
      usage: routed.usage,
      costMicros: prices === null ? null : aiUsageCostMicros(routed.usage, prices),
    });
  }
  return { toolset: chatbotToolset(routed.categories), usage: routed.usage };
}

async function chatbotSystem(
  ctx: TurnContext,
  config: AiSurfaceConfig,
  explain: ExplainTurnContext | null,
): Promise<AiSystemBlock[]> {
  const user = await userPromptContext(ctx.userId);
  const explainContext = explain !== null ? explainPromptBlock(explain) : null;
  return buildSystemBlocks({
    surface: 'chatbot',
    language: user.language,
    operatorPrompt: config.systemPrompt,
    userName: user.userName,
    companyCurrency: user.currency,
    now: new Date(),
    ...(explainContext !== null ? { explainContext } : {}),
  });
}

/** Fills the placeholder results of actions the user did not decide on. */
async function closeOpenActions(conversationId: string, accessScope: string): Promise<void> {
  const superseded = await supersedePendingActions(conversationId);
  for (const action of superseded) {
    await replaceToolResult(
      action.toolMessageId,
      action.toolCallId,
      NOT_CONFIRMED_RESULT,
      true,
      accessScope,
    );
    await completeToolCall(action.toolCallRowId, { status: 'rejected' });
  }
}

/** A chatbot turn for a new user message. */
export async function runChatMessageTurn(input: {
  ctx: TurnContext;
  conversation: AiConversationRow;
  config: AiSurfaceConfig;
  stream: AiEventStream;
  text: string;
  /** Claimed and checked by the route. */
  attachments: readonly ChatAttachment[];
  maxToolCalls: number;
  /** Explain conversations: the record, re-checked by the route for this turn. */
  explain?: ExplainTurnContext | null;
}): Promise<TurnRunResult | null> {
  const { ctx, conversation, config, stream } = input;
  const firstMessageId = generateId('aiMessage');
  sendStart(stream, conversation.id, firstMessageId, config);
  try {
    await closeOpenActions(conversation.id, ctx.accessScope);
    await appendMessage({
      conversationId: conversation.id,
      role: 'user',
      parts: [{ type: 'text', text: input.text }, ...attachmentParts(input.attachments)],
    });
    await setTitleIfEmpty(conversation.id, input.text.replace(/\s+/g, ' ').trim().slice(0, 80));
    const history = toAiMessages(
      await listMessages(conversation.id, ctx.accessScope, { isApiKey: ctx.isApiKey }),
    );
    const [system, routed] = await Promise.all([
      chatbotSystem(ctx, config, input.explain ?? null),
      routedChatbotToolset(ctx, conversation, config, history, stream.signal),
    ]);
    return await runLoop({
      ctx,
      conversation,
      config,
      stream,
      system,
      history,
      toolset: routed.toolset,
      maxToolCalls: input.maxToolCalls,
      ...(routed.usage !== undefined ? { priorUsage: routed.usage } : {}),
      firstMessageId,
      usageSiteId: null,
    });
  } catch (err) {
    ctx.log.error({ err, conversationId: conversation.id }, 'AI chat turn failed');
    failStream(stream, firstMessageId, turnErrorCode(err));
    return null;
  }
}

type DecisionCheck =
  | { ok: true; entry: ToolsetEntry; args: Record<string, unknown> }
  | { ok: false; refusal: AiToolRefusal };

const NO_LONGER_AVAILABLE: DecisionCheck = {
  ok: false,
  refusal: { reason: 'no_longer_available', modelText: 'This action is no longer available.' },
};

/**
 * The checks of the proposal, run again when the user confirms, as
 * the worker's `executeConfirmedToolCall` does: the station's OCPP version
 * (a station that reconnected with the other version would get the wrong
 * command: refused, never translated, since the card showed this one) and
 * the operation schema. The args hash and expiry are checked by the route.
 */
async function recheckConfirmedWrite(
  ctx: TurnContext,
  tool: AiCatalogTool,
  args: Record<string, unknown>,
): Promise<DecisionCheck> {
  const policy = toolPolicy(tool.operationId);
  const entry: ToolsetEntry = {
    tool,
    definition: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      strict: tool.strict,
    },
    fixedArgs: {},
    allowedValues: {},
    omitted: policy.omit,
  };
  const version = await checkOcppCommandVersion(ctx, { entry, args });
  if (!version.ok) return version;
  if (version.entry.tool.operationId !== tool.operationId) {
    return {
      ok: false,
      refusal: {
        reason: 'ocpp_version_mismatch',
        modelText:
          'The station now uses another OCPP version than when this command was proposed, so the confirmed command did not run.',
      },
    };
  }
  // The server added the impact when the write was proposed. The tool does not know the
  // argument, so it goes around the checks of what a model may send.
  const { [IMPACT_ARGUMENT]: impact, ...proposed } = args;
  const prepared = prepareToolCall(createToolset([entry]), tool.name, proposed);
  if (!prepared.ok) return { ok: false, refusal: prepared.refusal };
  if (impact === undefined) return { ok: true, entry: prepared.entry, args: prepared.args };
  return {
    ok: true,
    entry: {
      ...prepared.entry,
      tool: { ...tool, bodyParams: [...tool.bodyParams, IMPACT_ARGUMENT] },
    },
    args: { ...prepared.args, [IMPACT_ARGUMENT]: impact },
  };
}

/** The rest of a decision turn: the model answers with the outcome in its history. */
async function continueDecisionTurn(
  input: {
    ctx: TurnContext;
    conversation: AiConversationRow;
    config: AiSurfaceConfig;
    stream: AiEventStream;
    maxToolCalls: number;
    explain?: ExplainTurnContext | null;
  },
  firstMessageId: string,
): Promise<TurnRunResult | null> {
  const { ctx, conversation, config, stream } = input;
  const history = toAiMessages(
    await listMessages(conversation.id, ctx.accessScope, { isApiKey: ctx.isApiKey }),
  );
  const [system, routed] = await Promise.all([
    chatbotSystem(ctx, config, input.explain ?? null),
    routedChatbotToolset(ctx, conversation, config, history, stream.signal),
  ]);
  return runLoop({
    ctx,
    conversation,
    config,
    stream,
    system,
    history,
    toolset: routed.toolset,
    maxToolCalls: input.maxToolCalls,
    ...(routed.usage !== undefined ? { priorUsage: routed.usage } : {}),
    firstMessageId,
    usageSiteId: null,
  });
}

/**
 * Continues a chatbot turn after the user decided on a pending action: a
 * confirmed write runs now (once, as the user), a rejected one is reported
 * to the model, and the loop goes on.
 */
export async function runDecisionTurn(input: {
  ctx: TurnContext;
  conversation: AiConversationRow;
  config: AiSurfaceConfig;
  stream: AiEventStream;
  action: AiPendingActionRow;
  decision: 'confirmed' | 'rejected';
  maxToolCalls: number;
  /** Explain conversations: the record, re-checked by the route for this turn. */
  explain?: ExplainTurnContext | null;
}): Promise<TurnRunResult | null> {
  const { ctx, conversation, config, stream, action } = input;
  const firstMessageId = generateId('aiMessage');
  sendStart(stream, conversation.id, firstMessageId, config);
  try {
    const tool = AI_TOOL_CATALOG.find((t) => t.operationId === action.operationId);
    if (input.decision === 'rejected') {
      await replaceToolResult(
        action.toolMessageId,
        action.toolCallId,
        REJECTED_RESULT,
        false,
        ctx.accessScope,
      );
      await completeToolCall(action.toolCallRowId, { status: 'rejected' });
      stream.send({
        type: 'tool_step',
        toolCallId: action.toolCallRowId,
        name: tool?.name ?? action.operationId,
        status: 'rejected',
      });
    } else {
      const checked =
        tool === undefined || !surfaceOffers(toolPolicy(tool.operationId), 'chatbot')
          ? NO_LONGER_AVAILABLE
          : await recheckConfirmedWrite(ctx, tool, action.args as Record<string, unknown>);
      if (!checked.ok) {
        // The policy, the station's OCPP version or the operation schema
        // changed since the action was proposed: it does not run.
        await replaceToolResult(
          action.toolMessageId,
          action.toolCallId,
          JSON.stringify({ error: checked.refusal.modelText }),
          true,
          ctx.accessScope,
        );
        await completeToolCall(action.toolCallRowId, { status: 'refused' });
        stream.send({
          type: 'tool_step',
          toolCallId: action.toolCallRowId,
          name: tool?.name ?? action.operationId,
          status: 'refused',
          reason: checked.refusal.reason,
        });
        return await continueDecisionTurn(input, firstMessageId);
      }
      const outcome = await runToolCall(
        ctx.app,
        { entry: checked.entry, args: checked.args },
        ctx.authorization,
        {
          surface: 'chatbot',
          userId: ctx.userId,
          via: {
            channel: 'chat',
            conversationId: conversation.id,
            toolCallId: action.toolCallRowId,
          },
        },
      );
      await replaceToolResult(
        action.toolMessageId,
        action.toolCallId,
        outcome.content,
        outcome.status === 'error',
        ctx.accessScope,
      );
      await completeToolCall(action.toolCallRowId, {
        status: 'confirmed',
        httpStatus: outcome.httpStatus,
        latencyMs: outcome.latencyMs,
        redactionCounts: outcome.redactionCounts,
      });
      stream.send({
        type: 'tool_step',
        toolCallId: action.toolCallRowId,
        name: checked.entry.tool.name,
        status: outcome.status === 'ok' ? 'confirmed' : 'error',
        summary: outcome.summary,
        durationMs: outcome.latencyMs,
      });
      if (outcome.httpStatus === 401) {
        failStream(stream, firstMessageId, 'UNAUTHORIZED');
        return null;
      }
    }
    return await continueDecisionTurn(input, firstMessageId);
  } catch (err) {
    ctx.log.error({ err, conversationId: conversation.id }, 'AI decision turn failed');
    if (input.decision === 'confirmed') {
      // A failure before the outcome was recorded leaves the call row
      // pending: close it (a recorded outcome is kept, nothing runs again).
      try {
        await interruptConfirmedAction(action, ctx.accessScope);
      } catch (closeErr) {
        ctx.log.warn(
          { err: closeErr, conversationId: conversation.id, actionId: action.id },
          'Interrupted AI action could not be closed',
        );
      }
    }
    failStream(stream, firstMessageId, turnErrorCode(err));
    return null;
  }
}

/** Builds the support assist request message (server-written, trusted). */
function supportRequestText(caseNumber: string, isInternalNote: boolean): string {
  return isInternalNote
    ? `Write an internal note for support case ${caseNumber}. Read the case and its related data with the tools first.`
    : `Write a reply to the customer for support case ${caseNumber}. Read the case and its related data with the tools first.`;
}

/** A support assist turn: one draft for one case, reads pinned to the case. */
export async function runSupportAssistTurn(input: {
  ctx: TurnContext;
  conversation: AiConversationRow;
  config: AiSurfaceConfig;
  stream: AiEventStream;
  caseContext: SupportCaseContext;
  /** The case's site: the turn's usage is charged to it (null: no site). */
  siteId: string | null;
  caseNumber: string;
  /** The case driver's language: a customer reply is written in it. */
  driverLanguage: string | null;
  isInternalNote: boolean;
  maxToolCalls: number;
  /** Fresh automatic insights of the case, already framed as untrusted. */
  insightContext?: string | null;
}): Promise<TurnRunResult | null> {
  const { ctx, conversation, config, stream } = input;
  const firstMessageId = generateId('aiMessage');
  sendStart(stream, conversation.id, firstMessageId, config);
  // The company provider account is out of credit or quota: no draft until it
  // answers again (one probe per interval still runs). A personal key is
  // another account and is not paused.
  if (config.source === 'system' && (await aiProviderGate(config.provider)) === 'paused') {
    failStream(stream, firstMessageId, 'AI_PROVIDER_QUOTA_EXCEEDED');
    return null;
  }
  try {
    await appendMessage({
      conversationId: conversation.id,
      role: 'user',
      parts: [
        { type: 'text', text: supportRequestText(input.caseNumber, input.isInternalNote) },
        ...(input.insightContext != null && input.insightContext !== ''
          ? [{ type: 'text' as const, text: input.insightContext }]
          : []),
      ],
    });
    const user = await userPromptContext(ctx.userId);
    const system = buildSystemBlocks({
      surface: 'support',
      language: user.language,
      operatorPrompt: config.systemPrompt,
      userName: user.userName,
      companyCurrency: user.currency,
      now: new Date(),
      tone: config.tone,
      isInternalNote: input.isInternalNote,
      replyLanguage: input.driverLanguage,
    });
    const history = toAiMessages(
      await listMessages(conversation.id, ctx.accessScope, { isApiKey: ctx.isApiKey }),
    );
    return await runLoop({
      ctx,
      conversation,
      config,
      stream,
      system,
      history,
      toolset: supportToolset(input.caseContext),
      maxToolCalls: input.maxToolCalls,
      firstMessageId,
      usageSiteId: input.siteId,
    });
  } catch (err) {
    ctx.log.error({ err, conversationId: conversation.id }, 'AI support assist turn failed');
    failStream(stream, firstMessageId, turnErrorCode(err));
    return null;
  }
}
