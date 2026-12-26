// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { parseSupportSystemMessage } from '@evtivity/lib/support-system-message';

const VALUE_NAMES = {
  statusChanged: 'statuses',
  priorityChanged: 'priorities',
  categoryChanged: 'categories',
} as const;

/** A system message of a support case in the reader's language; an unknown text as it is stored. */
export function supportSystemMessageLabel(t: TFunction, body: string): string {
  const message = parseSupportSystemMessage(body);
  if (message == null) return body;
  if (
    message.kind === 'statusChanged' ||
    message.kind === 'priorityChanged' ||
    message.kind === 'categoryChanged'
  ) {
    const names = VALUE_NAMES[message.kind];
    const name = (value: string): string =>
      t(`supportCases.${names}.${value}`, { defaultValue: value.replace(/_/g, ' ') });
    return t(`supportCases.system.${message.kind}`, {
      from: name(message.from),
      to: name(message.to),
    });
  }
  const { kind, ...values } = message;
  return t(`supportCases.system.${kind}`, { replace: values });
}
