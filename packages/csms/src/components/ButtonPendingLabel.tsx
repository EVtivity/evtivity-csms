// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLayoutEffect, useRef } from 'react';
import { ButtonSpinner } from '@/components/ui/button-spinner';

/**
 * A button label with a spinner over it while `pending`. The text stays in place at zero opacity,
 * so the button keeps its size and its accessible name (hidden visibility would drop the name).
 * While pending the enclosing button is marked `aria-busy`. The button needs `relative`.
 */
export function ButtonPendingLabel({
  pending,
  children,
}: {
  pending: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const labelRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const button = labelRef.current?.closest('button, a');
    if (button == null || !pending) return;
    button.setAttribute('aria-busy', 'true');
    return () => {
      button.removeAttribute('aria-busy');
    };
  }, [pending]);
  return (
    <>
      {pending && (
        <span
          className="absolute inset-0 flex items-center justify-center"
          data-testid="button-pending-spinner"
          aria-hidden="true"
        >
          <ButtonSpinner />
        </span>
      )}
      <span ref={labelRef} className={pending ? 'opacity-0' : ''}>
        {children}
      </span>
    </>
  );
}
