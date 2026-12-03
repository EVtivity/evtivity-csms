// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { WysiwygEditor } from '../wysiwyg-editor';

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
});
