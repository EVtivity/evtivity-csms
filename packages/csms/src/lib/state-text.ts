// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/**
 * A stored or reported state in the user's language, for a badge: `in_use`, or an OCPP answer
 * such as `RebootRequired`. One without a text shows as words, never as the raw code.
 */
export function stateText(t: TFunction, state: string): string {
  const words = state.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  const key = words.toLowerCase().replace(/ /g, '_');
  return t(`states.${key}` as 'states.pending', {
    defaultValue: words.replace(/\b[a-z]/g, (c) => c.toUpperCase()),
  });
}
