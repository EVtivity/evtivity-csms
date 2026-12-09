// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { AttachButton } from '../attach-button';
import { CreditNoteButton } from '../credit-note-button';
import { DetachButton } from '../detach-button';
import { DownloadButton } from '../download-button';
import { DuplicateButton } from '../duplicate-button';
import { EmailButton } from '../email-button';
import { MakeDefaultButton } from '../make-default-button';
import { MarkPaidButton } from '../mark-paid-button';
import { PrintButton } from '../print-button';
import { RefreshButton } from '../refresh-button';
import { SendButton } from '../send-button';
import { UploadButton } from '../upload-button';
import { VoidButton } from '../void-button';
import { VerifyButton } from '../verify-button';
import { SaveButton } from '../save-button';

afterEach(() => {
  cleanup();
});

type Labeled = (props: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  size?: 'default' | 'header';
}) => React.JSX.Element;

// Each shared labeled button with its Lucide icon class and its color.
const BUTTONS: [string, Labeled, string, string][] = [
  ['PrintButton', PrintButton, 'lucide-printer', 'border-control'],
  ['DownloadButton', DownloadButton, 'lucide-download', 'border-control'],
  ['EmailButton', EmailButton, 'lucide-mail', 'border-control'],
  ['MarkPaidButton', MarkPaidButton, 'lucide-circle-check', 'border-control'],
  ['CreditNoteButton', CreditNoteButton, 'lucide-file-minus', 'bg-destructive'],
  ['VoidButton', VoidButton, 'lucide-ban', 'bg-destructive'],
  ['DuplicateButton', DuplicateButton, 'lucide-copy', 'border-control'],
  ['AttachButton', AttachButton, 'lucide-link2', 'border-control'],
  ['DetachButton', DetachButton, 'lucide-unlink', 'border-control'],
  ['MakeDefaultButton', MakeDefaultButton, 'lucide-star', 'border-control'],
  ['UploadButton', UploadButton, 'lucide-upload', 'border-control'],
  ['VerifyButton', VerifyButton, 'lucide-shield-check', 'border-control'],
];

describe('shared labeled action buttons', () => {
  it.each(BUTTONS)(
    '%s draws its icon and label at the default 40 px height',
    (_, Comp, icon, color) => {
      render(<Comp label="Act" onClick={vi.fn()} />);
      const button = screen.getByRole('button', { name: 'Act' });
      expect(button.querySelector('svg')?.getAttribute('class')).toContain(icon);
      expect(button.className).toContain(color);
      expect(button.className).toContain('h-10');
      expect(button.className).not.toContain('h-11');
    },
  );

  it.each(BUTTONS)('%s runs its action without submitting the form it sits in', (_, Comp) => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((e: React.SyntheticEvent) => {
      e.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <Comp label="Act" onClick={onClick} />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Act' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each(BUTTONS)('%s takes the detail page header size and stays disabled', (_, Comp) => {
    const onClick = vi.fn();
    render(<Comp label="Act" onClick={onClick} size="header" disabled />);
    const button = screen.getByRole('button', { name: 'Act' });
    expect(button.className).toContain('h-11');
    expect(button.className).toContain('sm:h-10');
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('draws Attach, Upload, Download and Send blue when they are the main action', () => {
    render(
      <>
        <AttachButton label="Pair" onClick={vi.fn()} variant="default" />
        <UploadButton label="Upload" onClick={vi.fn()} variant="default" />
        <DownloadButton label="Download" onClick={vi.fn()} variant="default" />
        <SendButton label="Send" onClick={vi.fn()} />
        <SendButton label="Test" onClick={vi.fn()} variant="outline" />
      </>,
    );
    for (const name of ['Pair', 'Upload', 'Download', 'Send']) {
      expect(screen.getByRole('button', { name }).className).toContain('bg-primary');
    }
    expect(screen.getByRole('button', { name: 'Test' }).className).toContain('border-control');
  });

  it('spans the width and carries a test id for a download in a card', () => {
    render(<DownloadButton label="PDF" onClick={vi.fn()} fullWidth testId="pdf" />);
    const button = screen.getByTestId('pdf');
    expect(button.className).toContain('w-full');
  });

  it('shows why Refresh is disabled and spins while pending', () => {
    render(<RefreshButton label="Refresh" onClick={vi.fn()} isPending title="Not supported" />);
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(button.getAttribute('title')).toBe('Not supported');
    expect(button).toHaveProperty('disabled', true);
    expect(button.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');
  });

  it('draws Save outline when another action is the main one, blue by default', () => {
    render(
      <>
        <SaveButton isPending={false} label="Save Draft" variant="outline" />
        <SaveButton isPending={false} label="Save" />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Save Draft' }).className).toContain(
      'border-control',
    );
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('bg-primary');
  });
});
