// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import type { UseMutationOptions, UseMutationResult } from '@tanstack/react-query';
import { setLeavingAfterCreate } from '@/lib/unsaved-changes';

/**
 * `useMutation` of an action that makes something new and then opens another page
 * (`navigate` in `onSuccess`). The old page stays until the new one is loaded, which can take
 * seconds on a slow network. `isPending` is true from `mutate` until an error or until the page
 * has changed (also when the same page then shows the new record), whatever `reset` does
 * meanwhile, so a second press on the button never creates a second record, not even one
 * that comes before the page shows the button as disabled. The way to the new
 * record asks no question about unsaved changes. An `onSuccess` that stays on the page
 * (Create and Add Another) returns false.
 */
export function useCreateMutation<TData = unknown, TVariables = void>(
  options: Omit<UseMutationOptions<TData, Error, TVariables>, 'onSuccess' | 'onMutate'> & {
    onSuccess: (data: TData, variables: TVariables) => unknown;
  },
): Omit<UseMutationResult<TData, Error, TVariables>, 'isPending'> & { isPending: boolean } {
  const { pathname } = useLocation();
  const [lockedOn, setLockedOn] = useState<string | null>(null);
  // Also at once, for a second press before the page shows the button as disabled.
  const sending = useRef(false);
  const { onSuccess, onError, onSettled, ...rest } = options;
  // The callbacks of the options run also after a `reset`, unlike those of `mutate`.
  const mutation = useMutation<TData, Error, TVariables>({
    ...rest,
    onMutate: () => {
      setLockedOn(pathname);
    },
    onSettled: (...args) => {
      sending.current = false;
      return onSettled?.(...args);
    },
    onSuccess: (data, variables) => {
      setLeavingAfterCreate(true);
      const result = onSuccess(data, variables);
      if (result === false) {
        setLeavingAfterCreate(false);
        setLockedOn(null);
      }
      return result;
    },
    onError: (...args) => {
      setLeavingAfterCreate(false);
      setLockedOn(null);
      return onError?.(...args);
    },
  });
  useEffect(
    () => () => {
      setLeavingAfterCreate(false);
    },
    [pathname],
  );
  const { mutate: send } = mutation;
  const mutate = useCallback<typeof send>(
    (...args) => {
      if (sending.current) return;
      sending.current = true;
      send(...args);
    },
    [send],
  );
  return { ...mutation, mutate, isPending: mutation.isPending || lockedOn === pathname };
}
