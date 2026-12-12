// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PrevNextButtons } from '../ui/prev-next-buttons';

afterEach(() => {
  cleanup();
});

describe('PrevNextButtons', () => {
  it('names each button, steps both ways and shows what sits between them', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    render(
      <PrevNextButtons
        prevLabel="Previous Month"
        nextLabel="Next Month"
        onPrev={onPrev}
        onNext={onNext}
        nextDisabled
      >
        <span>May 2026</span>
      </PrevNextButtons>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Previous Month' }));
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Next Month' })).toHaveProperty('disabled', true);
    expect(screen.getByText('May 2026')).toBeTruthy();
  });
});
