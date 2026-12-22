// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { tryParseJson } from '@evtivity/lib/safe-json';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ai/CodeBlock';

/** The longest string checked for JSON inside it; OCPP texts are at most 2500 characters. */
const MAX_NESTED_JSON_LENGTH = 4096;
/** A bare number too long for JavaScript, which parsing would round. */
const LONG_NUMBER = /[:,[]\s*-?\d{16}/;

/**
 * `JSON.stringify` replacer that shows a string holding a JSON object or array (a
 * station's `techInfo`) as that JSON instead of an escaped string. Any other string
 * stays as it is.
 */
function unwrapNestedJson(_key: string, value: unknown): unknown {
  if (typeof value !== 'string' || value.length > MAX_NESTED_JSON_LENGTH) return value;
  if (!/^\s*[{[]/.test(value) || LONG_NUMBER.test(value)) return value;
  // Text that is not JSON shows as the plain text it is.
  return tryParseJson(value) ?? value;
}

/** One-line preview of a JSON value for a table cell. */
export function jsonPreview(value: Record<string, unknown>): string {
  return JSON.stringify(value, unwrapNestedJson);
}

/**
 * The toggle in a log table cell: a one-line, truncated preview of the JSON
 * with a chevron. It names its state in `aria-expanded` and points at the
 * detail panel with `aria-controls`. The row around it toggles on click too,
 * so the button stops its click from reaching the row.
 */
export function JsonPreviewToggle({
  value,
  expanded,
  onToggle,
  controlsId,
}: {
  value: Record<string, unknown>;
  expanded: boolean;
  onToggle: () => void;
  controlsId: string;
}): React.JSX.Element {
  const Icon = expanded ? ChevronDown : ChevronRight;
  return (
    <Button
      type="button"
      variant="ghost"
      size="row-sm"
      className="min-w-0 max-w-md font-mono"
      aria-expanded={expanded}
      aria-controls={controlsId}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{jsonPreview(value)}</span>
    </Button>
  );
}

/**
 * The expanded detail under a log row: the value as indented JSON in the
 * shared code block with its copy button. `w-0 min-w-full` keeps a long line
 * from widening the table: the block takes the cell's width and scrolls.
 */
export function JsonDetailBlock({
  id,
  value,
}: {
  id: string;
  value: Record<string, unknown>;
}): React.JSX.Element {
  return (
    <div id={id} className="w-0 min-w-full" data-testid="json-detail">
      <CodeBlock code={JSON.stringify(value, unwrapNestedJson, 2)} language="JSON" bounded />
    </div>
  );
}
