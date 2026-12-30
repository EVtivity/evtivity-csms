// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The `redactedFields` of a tool policy applied to an answer: when the tool runs
 * (`injectToolCall`) and when a stored conversation is read, so an answer stored before a field
 * was listed loses it too. The only reader of `redactedFields` besides the catalog checks.
 */

import { tryParseJson } from '@evtivity/lib';
import { REDACTED, redactToolText, redactToolValue } from '@evtivity/ai/redact';
import type { RedactionCounts } from '@evtivity/ai/redact';
import { AI_TOOL_CATALOG } from './catalog.js';
import { toolPolicy } from './policy.js';
import type { AiSurface } from './policy.js';

/** The body of an answer of the tool, redacted for the surface: parsed JSON, or text. */
export function redactToolBody(
  operationId: string,
  body: string,
  surface: AiSurface,
): { value: unknown; text: string; counts: RedactionCounts } {
  const { redactedFields } = toolPolicy(operationId);
  const parsed = tryParseJson(body);
  if (parsed !== undefined) {
    const { value, counts } = redactToolValue(parsed, surface, redactedFields);
    return { value, text: JSON.stringify(value), counts };
  }
  // Fields cannot be told apart in plain text: a tool with redacted fields hands on none of it.
  const { text, counts } = redactToolText(
    redactedFields.length > 0 && body !== '' ? REDACTED : body,
    surface,
  );
  return { value: text, text, counts };
}

const OPERATION_OF_TOOL = new Map(AI_TOOL_CATALOG.map((tool) => [tool.name, tool.operationId]));

/** A stored result: the frame and the status line around the body (`runToolCall`). */
const STORED_RESULT =
  /^((?:<untrusted [^>\n]*>\n)?(?:HTTP \d+\n)?)([\s\S]*?)((?:\n<\/untrusted>)?)$/;

/**
 * The stored content of a tool result without the redacted fields of its tool. A body that was
 * cut to its longest length is no JSON any more: it goes as a whole when it names such a field.
 */
export function withoutRedactedFields(toolName: string, content: string): string {
  const operationId = OPERATION_OF_TOOL.get(toolName);
  const fields = operationId === undefined ? [] : toolPolicy(operationId).redactedFields;
  if (operationId === undefined || !fields.some((field) => content.includes(`"${field}"`))) {
    return content;
  }
  const [, head = '', body = '', tail = ''] = STORED_RESULT.exec(content) ?? [];
  return `${head}${redactToolBody(operationId, body, 'chatbot').text}${tail}`;
}
