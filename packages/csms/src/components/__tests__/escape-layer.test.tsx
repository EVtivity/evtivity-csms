// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useEscapeLayer } from '@/components/ui/escape-layer';

afterEach(cleanup);

describe('useEscapeLayer', () => {
  it('acts on the state the page shows, from the moment it is shown', () => {
    const calls: string[] = [];
    // Escape pressed as soon as the new state is in the page, before the browser is idle.
    function Panel({ state }: { state: string }): null {
      useEscapeLayer(() => {
        calls.push(state);
      });
      useLayoutEffect(() => {
        if (state === 'answering') {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        }
      });
      return null;
    }
    const view = render(<Panel state="idle" />);
    view.rerender(<Panel state="answering" />);
    expect(calls).toEqual(['answering']);
  });

  it('hears Escape before the first paint', () => {
    const onEscape = vi.fn();
    function Panel(): null {
      useEscapeLayer(onEscape);
      useLayoutEffect(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      }, []);
      return null;
    }
    render(<Panel />);
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});
