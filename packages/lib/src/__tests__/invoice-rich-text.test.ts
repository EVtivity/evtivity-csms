// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  RichTextNotAllowedError,
  htmlToRichText,
  isRichTextEmpty,
  plainRichText,
  richTextSchema,
  richTextToHtml,
} from '../invoice-rich-text.js';

describe('invoice rich text', () => {
  it('reads paragraphs, bold, italic and both lists', () => {
    expect(
      htmlToRichText(
        '<p>Hello <strong>bold</strong> and <em>italic</em></p><ul><li><p>one</p></li></ul><ol><li><p>two</p></li></ol>',
      ),
    ).toEqual([
      {
        type: 'paragraph',
        children: [
          { text: 'Hello ' },
          { text: 'bold', bold: true },
          { text: ' and ' },
          { text: 'italic', italic: true },
        ],
      },
      { type: 'bulletList', items: [{ type: 'listItem', children: [{ text: 'one' }] }] },
      { type: 'orderedList', items: [{ type: 'listItem', children: [{ text: 'two' }] }] },
    ]);
  });

  it('round trips every node through the editor HTML', () => {
    const tree = htmlToRichText(
      '<p>a <strong><em>b</em></strong> c&amp;d</p><ul><li><p>x</p></li><li><p>y</p></li></ul><ol><li><p>z</p></li></ol>',
    );
    expect(htmlToRichText(richTextToHtml(tree))).toEqual(tree);
    expect(richTextSchema.safeParse(tree).success).toBe(true);
  });

  it.each([
    '<a href="https://evil.example">x</a>',
    '<img src="x">',
    '<table><tr><td>x</td></tr></table>',
    '<script>alert(1)</script>',
    '<style>p{}</style>',
    '<p onclick="x()">x</p>',
    '<p style="color:red">x</p>',
    '<ul><li><ul><li>nested</li></ul></li></ul>',
  ])('refuses %s', (html) => {
    expect(() => htmlToRichText(html)).toThrow(RichTextNotAllowedError);
  });

  it('escapes text when writing HTML', () => {
    expect(richTextToHtml(plainRichText('<b>&'))).toBe('<p>&lt;b&gt;&amp;</p>');
  });

  it('refuses a text over 2,000 characters and any extra key', () => {
    expect(richTextSchema.safeParse(plainRichText('x'.repeat(2001))).success).toBe(false);
    expect(
      richTextSchema.safeParse([{ type: 'paragraph', children: [{ text: 'x', href: 'y' }] }])
        .success,
    ).toBe(false);
  });

  it('knows an empty text', () => {
    expect(isRichTextEmpty([])).toBe(true);
    expect(isRichTextEmpty(htmlToRichText('<p></p>'))).toBe(true);
    expect(isRichTextEmpty(plainRichText('x'))).toBe(false);
  });
});
