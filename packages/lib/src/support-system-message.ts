// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** What a system message of a support case says, for a client to show in its language. */
export type SupportSystemMessage =
  | { kind: 'statusChanged'; from: string; to: string }
  | { kind: 'priorityChanged'; from: string; to: string }
  | { kind: 'categoryChanged'; from: string; to: string }
  | { kind: 'assigned'; name: string }
  | { kind: 'assignmentRemoved' }
  | { kind: 'refundRequested'; amount: string; session: string }
  | { kind: 'refundIssued'; amount: string; session: string }
  | { kind: 'driverClosed' }
  | { kind: 'driverReopened' };

export const DRIVER_CLOSED_MESSAGE = 'Closed by the driver';
export const DRIVER_REOPENED_MESSAGE = 'Reopened by the driver';

/** The stored text of a system message: one English sentence, which every client can show as it is. */
export function supportSystemMessageText(message: SupportSystemMessage): string {
  switch (message.kind) {
    case 'statusChanged':
      return `Status changed from ${message.from} to ${message.to}`;
    case 'priorityChanged':
      return `Priority changed from ${message.from} to ${message.to}`;
    case 'categoryChanged':
      return `Category changed from ${message.from} to ${message.to}`;
    case 'assigned':
      return `Assigned to ${message.name}`.trimEnd();
    case 'assignmentRemoved':
      return 'Assignment removed';
    case 'refundRequested':
      return `Refund of ${message.amount} requested for session ${message.session}; awaiting the payment provider's confirmation`;
    case 'refundIssued':
      return `Refund of ${message.amount} issued for session ${message.session}`;
    case 'driverClosed':
      return DRIVER_CLOSED_MESSAGE;
    case 'driverReopened':
      return DRIVER_REOPENED_MESSAGE;
  }
}

const CHANGED = /^(Status|Priority|Category) changed from (\w+) to (\w+)$/;
const CHANGED_KIND = {
  Status: 'statusChanged',
  Priority: 'priorityChanged',
  Category: 'categoryChanged',
} as const;
const REFUND = /^Refund of (.+?) (requested|issued) for session ([^;]+?)(?:;.*)?$/;

/**
 * Reads a stored system message back, null for a text it does not know (a client
 * then shows the text as it is). Only for messages with sender type `system`:
 * a person can write the same words.
 */
export function parseSupportSystemMessage(body: string): SupportSystemMessage | null {
  const changed = CHANGED.exec(body);
  if (changed != null) {
    const [, field, from = '', to = ''] = changed;
    return { kind: CHANGED_KIND[field as keyof typeof CHANGED_KIND], from, to };
  }
  const refund = REFUND.exec(body);
  if (refund != null) {
    const [, amount = '', what, session = ''] = refund;
    return { kind: what === 'issued' ? 'refundIssued' : 'refundRequested', amount, session };
  }
  if (body.startsWith('Assigned to ')) {
    return { kind: 'assigned', name: body.slice('Assigned to '.length) };
  }
  if (body === 'Assignment removed') return { kind: 'assignmentRemoved' };
  if (body === DRIVER_CLOSED_MESSAGE) return { kind: 'driverClosed' };
  if (body === DRIVER_REOPENED_MESSAGE) return { kind: 'driverReopened' };
  return null;
}
