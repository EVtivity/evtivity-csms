// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WysiwygEditor, linkSchemeAllowed } from '../wysiwyg-editor';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('WysiwygEditor', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('registers each extension once and keeps links', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { container } = render(
      <WysiwygEditor
        value='<p><a href="https://example.com">Example</a></p>'
        onChange={() => {}}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('a[href="https://example.com"]')).not.toBeNull();
    });
    const duplicateWarnings = warn.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === 'string' && arg.includes('Duplicate extension names')),
    );
    expect(duplicateWarnings).toEqual([]);
  });

  it('offers only bold, italic, lists, undo and redo in the invoice text variant', () => {
    const { container } = render(
      <WysiwygEditor value="<p>Hi</p>" onChange={() => {}} variant="invoiceText" />,
    );
    const titles = Array.from(container.querySelectorAll('button[title]')).map((b) =>
      b.getAttribute('title'),
    );
    expect(titles).toEqual([
      'editor.bold',
      'editor.italic',
      'editor.bulletList',
      'editor.orderedList',
      'editor.undo',
      'editor.redo',
    ]);
  });

  it('asks for the link address in a dialog instead of the browser prompt', () => {
    const prompt = vi.spyOn(window, 'prompt');
    const { container } = render(<WysiwygEditor value="<p>Hi</p>" onChange={() => {}} />);
    fireEvent.click(container.querySelector('button[title="editor.insertLink"]') as HTMLElement);
    expect(prompt).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
    const field = screen.getByLabelText('editor.linkUrl');
    fireEvent.click(
      screen.getAllByRole('button', { name: 'editor.insertLink' }).at(-1) as HTMLElement,
    );
    expect(screen.getByText('validation.required')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(field, { target: { value: 'https://example.com' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses a javascript: link and keeps the dialog open (review AF-I2)', () => {
    const onChange = vi.fn();
    const { container } = render(<WysiwygEditor value="<p>Hi</p>" onChange={onChange} />);
    fireEvent.click(container.querySelector('button[title="editor.insertLink"]') as HTMLElement);
    const field = screen.getByLabelText('editor.linkUrl');
    fireEvent.change(field, { target: { value: 'javascript:alert(1)' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('editor.linkUrlScheme')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('accepts only http, https and mailto addresses', () => {
    for (const url of ['https://example.com/a', 'http://example.com', 'mailto:ops@example.com']) {
      expect(linkSchemeAllowed(url), url).toBe(true);
    }
    for (const url of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      'example.com',
      '/relative',
    ]) {
      expect(linkSchemeAllowed(url), url).toBe(false);
    }
  });
});
