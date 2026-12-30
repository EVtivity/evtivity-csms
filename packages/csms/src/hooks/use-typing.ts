// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { formOf, onNumberRefused } from '@/lib/typed-decimal';

/**
 * True while a person types in a number field: a text that is not finished is not refused yet.
 * A save of its form that was refused for such a text ends it, also while the cursor is still in
 * the field (Enter), so the field says what is wrong. Typing on begins it again.
 * The setter takes the field, or null when the person leaves it.
 */
export function useTyping(): [boolean, (field: Element | null) => void] {
  const [field, setField] = useState<Element | null>(null);
  useEffect(
    () =>
      field == null
        ? undefined
        : onNumberRefused((form) => {
            if (formOf(field) !== form) return;
            // The field is marked before the focus goes to the first wrong one.
            flushSync(() => {
              setField(null);
            });
          }),
    [field],
  );
  return [field != null, setField];
}
