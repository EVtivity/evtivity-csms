// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { DownloadButton } from '../download-button';

afterEach(() => {
  cleanup();
});

describe('DownloadButton', () => {
  it('draws the download icon and label, outline by default, and runs without submitting', () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((e: React.SyntheticEvent) => {
      e.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <DownloadButton label="Download PDF" onClick={onClick} />
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Download PDF' });
    expect(button.querySelector('svg')?.getAttribute('class')).toContain('lucide-download');
    expect(button.className).toContain('border-control');
    expect(button.className).toContain('gap-2');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('spans a card on phones, carries its test id and stays disabled while busy', () => {
    const onClick = vi.fn();
    render(<DownloadButton label="PDF" onClick={onClick} fullWidth testId="pdf" disabled />);
    const button = screen.getByTestId('pdf');
    expect(button.className).toContain('w-full');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
