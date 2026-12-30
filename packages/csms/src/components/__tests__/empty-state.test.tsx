// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared empty state: centered, with an
// optional small icon, a title, one help sentence and an action; with only a
// text it stays one centered muted line. ProgressLine marks an action in
// progress as a status.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Inbox } from 'lucide-react';
import { EmptyState, ErrorState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { ProgressLine } from '@/components/ui/progress-line';

afterEach(cleanup);

describe('EmptyState', () => {
  it('is one centered muted line with only a text', () => {
    render(<EmptyState>Nothing here</EmptyState>);
    const el = screen.getByTestId('empty-state');
    expect(el.tagName).toBe('P');
    expect(el.className).toContain('text-center');
    expect(el.className).toContain('text-muted-foreground');
    expect(el.textContent).toBe('Nothing here');
  });

  it('draws the icon, title, help sentence and action, centered', () => {
    render(
      <EmptyState
        icon={Inbox}
        title="No images"
        description="Upload the first image of this station."
        action={<button type="button">Upload</button>}
        testId="images-empty"
      />,
    );
    const el = screen.getByTestId('images-empty');
    expect(el.className).toContain('items-center');
    expect(el.className).toContain('text-center');
    const icon = el.querySelector('svg');
    expect(icon?.getAttribute('class')).toContain('h-8 w-8');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('No images').className).toContain('font-semibold');
    expect(screen.getByText('Upload the first image of this station.').className).toContain(
      'text-muted-foreground',
    );
    expect(screen.getByRole('button', { name: 'Upload' })).toBeTruthy();
  });
});

describe('ErrorState', () => {
  it('does not send the form that Retry and the page buttons stand in', () => {
    const onSubmit = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <ErrorState onRetry={() => undefined} />
        <Pagination page={2} totalPages={3} onPageChange={() => undefined} />
      </form>,
    );
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('takes a test id of its own', () => {
    render(<ErrorState testId="coverage-error" />);
    expect(screen.getByTestId('coverage-error').getAttribute('role')).toBe('alert');
  });
});

describe('ProgressLine', () => {
  it('announces the action in progress with the spinner and its text', () => {
    render(<ProgressLine testId="busy">Waiting for the station</ProgressLine>);
    const el = screen.getByTestId('busy');
    expect(el.getAttribute('role')).toBe('status');
    expect(el.querySelector('img')).not.toBeNull();
    expect(el.textContent).toBe('Waiting for the station');
  });

  it('sits inside a line of text when inline', () => {
    render(
      <ProgressLine as="inline" testId="busy">
        Starting
      </ProgressLine>,
    );
    expect(screen.getByTestId('busy').tagName).toBe('SPAN');
  });
});
