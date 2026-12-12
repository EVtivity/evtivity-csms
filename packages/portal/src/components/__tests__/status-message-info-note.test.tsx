// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { SavedMessage, StatusMessage } from '../saved-message';
import { InfoNote } from '../ui/info-note';

describe('StatusMessage', () => {
  afterEach(cleanup);

  it('shows a success result as a status line', () => {
    render(<StatusMessage tone="success">settings.testSuccess</StatusMessage>);
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('settings.testSuccess');
    expect(line.className).toContain('text-sm');
    expect(line.className).toContain('text-success');
  });

  it('shows a failed result as an alert line', () => {
    render(<StatusMessage tone="error">settings.testFailed</StatusMessage>);
    const line = screen.getByRole('alert');
    expect(line.className).toContain('text-destructive');
    expect(line.className).not.toContain('text-success');
  });

  it('keeps SavedMessage as the success default with its test id and extra classes', () => {
    render(<SavedMessage className="text-right" />);
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('common.saved');
    expect(line.getAttribute('data-testid')).toBe('saved-message');
    expect(line.className).toContain('text-success');
    expect(line.className).toContain('text-right');
  });
});

describe('InfoNote', () => {
  afterEach(cleanup);

  it('draws an info note in the info color by default', () => {
    const { container } = render(<InfoNote>hint</InfoNote>);
    const note = container.querySelector('p');
    expect(note?.className).toContain('text-info');
    expect(note?.className).toContain('text-xs');
    expect(container.querySelector('svg.lucide-info')).not.toBeNull();
  });

  it('draws a field warning with the small warning icon', () => {
    const { container } = render(
      <InfoNote tone="warning" role="alert">
        warning
      </InfoNote>,
    );
    const note = screen.getByRole('alert');
    expect(note.className).toContain('text-warning-text');
    expect(note.className).toContain('text-xs');
    expect(note.className).not.toContain('text-info');
    const icon = container.querySelector('svg');
    expect(icon?.getAttribute('class')).toMatch(/lucide-(alert-)?triangle/);
    expect(icon?.getAttribute('class')).toContain('h-3');
    expect(note.textContent).toBe('warning');
  });
});
