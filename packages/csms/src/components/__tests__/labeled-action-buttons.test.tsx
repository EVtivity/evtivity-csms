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
import { RecordPaymentButton } from '../record-payment-button';
import { RefreshButton } from '../refresh-button';
import { RefundButton } from '../refund-button';
import { SendButton } from '../send-button';
import { StartButton } from '../start-button';
import { UploadButton } from '../upload-button';
import { VoidButton } from '../void-button';
import { VerifyButton } from '../verify-button';
import { SaveButton } from '../save-button';
import { ImportButton } from '../import-button';
import { PushButton } from '../push-button';
import { GenerateButton } from '../generate-button';
import type { WriteAccess } from '@/lib/write-access';

// The shared buttons read the viewer's permissions; these tests pass access="local".
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { permissions: string[] }) => unknown) => select({ permissions: [] }),
}));

afterEach(() => {
  cleanup();
});

type Labeled = (props: {
  access: WriteAccess;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  size?: 'default' | 'header';
}) => React.JSX.Element | null;

// Each shared labeled button with its Lucide icon class and its color.
const BUTTONS: [string, Labeled, string, string][] = [
  ['PrintButton', PrintButton, 'lucide-printer', 'border-control'],
  ['DownloadButton', DownloadButton, 'lucide-download', 'border-control'],
  ['EmailButton', EmailButton, 'lucide-mail', 'border-control'],
  ['MarkPaidButton', MarkPaidButton, 'lucide-circle-check', 'border-control'],
  ['RecordPaymentButton', RecordPaymentButton, 'lucide-banknote', 'border-control'],
  ['CreditNoteButton', CreditNoteButton, 'lucide-file-minus', 'bg-destructive'],
  ['VoidButton', VoidButton, 'lucide-ban', 'bg-destructive'],
  ['RefundButton', RefundButton, 'lucide-rotate-ccw', 'bg-destructive'],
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
      render(<Comp access="local" label="Act" onClick={vi.fn()} />);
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
        <Comp access="local" label="Act" onClick={onClick} />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Act' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each(BUTTONS)('%s takes the detail page header size and stays disabled', (_, Comp) => {
    const onClick = vi.fn();
    render(<Comp access="local" label="Act" onClick={onClick} size="header" disabled />);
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
        <AttachButton access="local" label="Pair" onClick={vi.fn()} variant="default" />
        <UploadButton access="local" label="Upload" onClick={vi.fn()} variant="default" />
        <DownloadButton label="Download" onClick={vi.fn()} variant="default" />
        <SendButton access="local" label="Send" onClick={vi.fn()} />
        <SendButton access="local" label="Test" onClick={vi.fn()} variant="outline" />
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

  it('keeps the Download icon beside its label and shows the pending ring while busy', () => {
    const onClick = vi.fn();
    render(<DownloadButton label="Export" onClick={onClick} pending />);
    const button = screen.getByRole('button', { name: 'Export' });
    expect(button).toHaveProperty('disabled', true);
    expect(button.className).toContain('relative');
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    const row = button.querySelector('svg.lucide-download')?.parentElement;
    expect(row?.className.split(' ')).toEqual(
      expect.arrayContaining(['flex', 'items-center', 'gap-2']),
    );
    expect(row?.textContent).toBe('Export');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('shows the pending ring over the Upload label and keeps its icon in the row', () => {
    render(<UploadButton access="local" label="Upload Letterhead" onClick={vi.fn()} pending />);
    const button = screen.getByRole('button', { name: 'Upload Letterhead' });
    expect(button).toHaveProperty('disabled', true);
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    const row = button.querySelector('svg.lucide-upload')?.parentElement;
    expect(row?.className.split(' ')).toEqual(expect.arrayContaining(['flex', 'items-center']));
    expect(row?.textContent).toBe('Upload Letterhead');
  });

  it('shows why Refresh is disabled and spins while pending', () => {
    render(<RefreshButton label="Refresh" onClick={vi.fn()} isPending title="Not supported" />);
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(button.getAttribute('title')).toBe('Not supported');
    expect(button).toHaveProperty('disabled', true);
    expect(button.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');
  });

  it('shows the pending ring over the Refresh label without spinning the icon', () => {
    const onClick = vi.fn();
    render(<RefreshButton label="Refresh Status" onClick={onClick} pending />);
    const button = screen.getByRole('button', { name: 'Refresh Status' });
    expect(button).toHaveProperty('disabled', true);
    expect(button.className).toContain('relative');
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    const icon = button.querySelector('svg.lucide-refresh-cw');
    expect(icon?.getAttribute('class')).not.toContain('animate-spin');
    expect(icon?.parentElement?.textContent).toBe('Refresh Status');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('hides the Refresh and Upload labels between sm and 85rem when compact, named by the label', () => {
    render(
      <>
        <RefreshButton label="Refresh from Station" onClick={vi.fn()} size="sm" compact />
        <UploadButton
          access="local"
          label="Push Configuration"
          onClick={vi.fn()}
          size="sm"
          compact
        />
      </>,
    );
    for (const name of ['Refresh from Station', 'Push Configuration']) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('title')).toBe(name);
      expect(button.className).toContain('px-3');
      const label = button.querySelector('span.sm\\:max-\\[85rem\\]\\:sr-only');
      expect(label?.textContent).toBe(name);
      expect(label?.children).toHaveLength(0);
    }
  });

  it('hides the Generate label below sm when phoneCompact, named by the label', () => {
    render(
      <GenerateButton access="local" label="Rechnung erstellen" onClick={vi.fn()} phoneCompact />,
    );
    const button = screen.getByRole('button', { name: 'Rechnung erstellen' });
    expect(button.getAttribute('title')).toBe('Rechnung erstellen');
    expect(button.querySelector('svg.lucide-file-plus')).not.toBeNull();
    const label = button.querySelector('span.max-sm\\:sr-only');
    expect(label?.textContent).toBe('Rechnung erstellen');
    expect(label?.children).toHaveLength(0);
  });

  it('keeps the Generate label visible and sets no title unless phoneCompact', () => {
    render(<GenerateButton access="local" label="Generate Report" onClick={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Generate Report' });
    expect(button.getAttribute('title')).toBeNull();
    expect(button.querySelector('.max-sm\\:sr-only')).toBeNull();
  });

  it('keeps the label visible and sets no title unless compact', () => {
    render(<UploadButton access="local" label="Upload Logo" onClick={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Upload Logo' });
    expect(button.getAttribute('title')).toBeNull();
    expect(button.querySelector('.sm\\:max-\\[85rem\\]\\:sr-only')).toBeNull();
  });

  it('shows the pending ring over the Start label and refuses clicks while pending', () => {
    const onClick = vi.fn();
    render(
      <StartButton
        access="local"
        label="Run Tests"
        onClick={onClick}
        pending
        className="col-span-2"
      />,
    );
    const button = screen.getByRole('button', { name: 'Run Tests' });
    expect(button).toHaveProperty('disabled', true);
    expect(button.className.split(' ')).toEqual(expect.arrayContaining(['relative', 'col-span-2']));
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    const row = button.querySelector('svg.lucide-play')?.parentElement;
    expect(row?.className.split(' ')).toEqual(expect.arrayContaining(['flex', 'items-center']));
    expect(row?.textContent).toBe('Run Tests');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('submits its form from a Download button without onClick and takes layout classes', () => {
    const onSubmit = vi.fn((e: React.SyntheticEvent) => {
      e.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <DownloadButton type="submit" variant="default" label="Fetch" className="w-full" />
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Fetch' });
    expect(button.className).toContain('w-full');
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('draws Save outline when another action is the main one, blue by default', () => {
    render(
      <>
        <SaveButton access="local" isPending={false} label="Save Draft" variant="outline" />
        <SaveButton access="local" isPending={false} label="Save" />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Save Draft' }).className).toContain(
      'border-control',
    );
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('bg-primary');
  });
});

// A pending action keeps its label and shows the ring over it (never progress
// text in place of the label, frontend/ui.md "Button loading state").
describe.each([
  ['ImportButton', ImportButton, 'lucide-upload'],
  ['PushButton', PushButton, 'lucide-upload'],
  ['GenerateButton', GenerateButton, 'lucide-file-plus'],
  ['SendButton', SendButton, 'lucide-send'],
] as const)('%s pending', (_name, Component, iconClass) => {
  it('keeps the label, shows the ring and refuses clicks while pending', () => {
    const onClick = vi.fn();
    render(<Component access="local" label="Go" onClick={onClick} pending />);
    const button = screen.getByRole('button', { name: 'Go' });
    expect(button).toHaveProperty('disabled', true);
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    expect(button.querySelector(`svg.${iconClass}`)?.parentElement?.textContent).toBe('Go');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('shows no ring while idle', () => {
    render(<Component access="local" label="Go" onClick={vi.fn()} />);
    expect(screen.queryByTestId('button-pending-spinner')).toBeNull();
    expect(screen.getByRole('button', { name: 'Go' })).toHaveProperty('disabled', false);
  });
});
