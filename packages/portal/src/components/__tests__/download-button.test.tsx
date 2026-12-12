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

  // A bare icon in the pending label span is a block (preflight) and stacked above the label.
  it('keeps the icon beside its label in one row and shows the pending ring while busy', () => {
    const onClick = vi.fn();
    const { rerender } = render(<DownloadButton label="Download My Data" onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Download My Data' });
    const row = button.querySelector('svg.lucide-download')?.parentElement;
    expect(row?.tagName).toBe('SPAN');
    expect(row?.className.split(' ')).toEqual(
      expect.arrayContaining(['flex', 'items-center', 'gap-2']),
    );
    expect(row?.textContent).toBe('Download My Data');
    expect(screen.queryByTestId('button-pending-spinner')).toBeNull();
    rerender(<DownloadButton label="Download My Data" onClick={onClick} pending />);
    expect(button).toHaveProperty('disabled', true);
    expect(button.className).toContain('relative');
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
