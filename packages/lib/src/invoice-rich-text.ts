// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { Parser } from 'htmlparser2';

/**
 * Operator text on invoice templates (intro, closing, footer): a typed tree of
 * paragraphs and bullet or numbered lists holding text runs with bold and
 * italic. Never stored as HTML. Browser-safe (`@evtivity/lib/invoice-rich-text`).
 */

/** The longest text of one field in one language, counted over its runs. */
export const INVOICE_RICH_TEXT_MAX_CHARS = 2000;

export const richTextRunSchema = z
  .object({
    text: z.string().max(INVOICE_RICH_TEXT_MAX_CHARS),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
  })
  .strict();

export const richTextListItemSchema = z
  .object({ type: z.literal('listItem'), children: z.array(richTextRunSchema).max(200) })
  .strict();

export const richTextBlockSchema = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('paragraph'), children: z.array(richTextRunSchema).max(200) })
    .strict(),
  z
    .object({ type: z.literal('bulletList'), items: z.array(richTextListItemSchema).max(100) })
    .strict(),
  z
    .object({ type: z.literal('orderedList'), items: z.array(richTextListItemSchema).max(100) })
    .strict(),
]);

export const richTextSchema = z
  .array(richTextBlockSchema)
  .max(100)
  .refine((blocks) => richTextLength(blocks) <= INVOICE_RICH_TEXT_MAX_CHARS, {
    message: `At most ${String(INVOICE_RICH_TEXT_MAX_CHARS)} characters`,
  });

export type RichTextRun = z.infer<typeof richTextRunSchema>;
export type RichTextListItem = z.infer<typeof richTextListItemSchema>;
export type RichTextBlock = z.infer<typeof richTextBlockSchema>;
export type RichText = RichTextBlock[];

/** Every run of the text, in reading order. */
export function richTextRuns(blocks: readonly RichTextBlock[]): RichTextRun[] {
  const runs: RichTextRun[] = [];
  for (const block of blocks) {
    if (block.type === 'paragraph') runs.push(...block.children);
    else for (const item of block.items) runs.push(...item.children);
  }
  return runs;
}

export function richTextLength(blocks: readonly RichTextBlock[]): number {
  return richTextRuns(blocks).reduce((sum, run) => sum + run.text.length, 0);
}

export function isRichTextEmpty(blocks: readonly RichTextBlock[]): boolean {
  return richTextRuns(blocks).every((run) => run.text.trim() === '');
}

/** The HTML elements the invoice text editor may produce. */
const ALLOWED_ELEMENTS = new Set(['p', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'br']);

export class RichTextNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RichTextNotAllowedError';
  }
}

/**
 * The tree of the editor's HTML. Refuses any element outside paragraphs,
 * lists, bold, italic and line breaks, and any attribute, so links, images,
 * tables, scripts, styles and event handlers never reach a template. A line
 * break ends the run and starts the next one with a newline.
 */
export function htmlToRichText(html: string): RichText {
  const blocks: RichText = [];
  let paragraph: RichTextRun[] | null = null;
  let list: { type: 'bulletList' | 'orderedList'; items: RichTextListItem[] } | null = null;
  let item: RichTextRun[] | null = null;
  let bold = 0;
  let italic = 0;
  let error: string | null = null;

  const target = (): RichTextRun[] => {
    if (item != null) return item;
    if (paragraph == null) {
      paragraph = [];
      blocks.push({ type: 'paragraph', children: paragraph });
    }
    return paragraph;
  };
  const push = (text: string): void => {
    if (text === '') return;
    const run: RichTextRun = { text };
    if (bold > 0) run.bold = true;
    if (italic > 0) run.italic = true;
    const runs = target();
    const last = runs.at(-1);
    if (last != null && last.bold === run.bold && last.italic === run.italic) last.text += text;
    else runs.push(run);
  };

  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (error != null) return;
        if (!ALLOWED_ELEMENTS.has(name)) {
          error = `<${name}> is not allowed in invoice texts`;
          return;
        }
        if (Object.keys(attributes).length > 0) {
          error = `Attributes are not allowed in invoice texts (<${name}>)`;
          return;
        }
        switch (name) {
          case 'p':
            if (item == null) {
              paragraph = [];
              blocks.push({ type: 'paragraph', children: paragraph });
            }
            break;
          case 'ul':
          case 'ol':
            if (list != null) {
              error = 'Nested lists are not allowed in invoice texts';
              return;
            }
            paragraph = null;
            list = { type: name === 'ul' ? 'bulletList' : 'orderedList', items: [] };
            blocks.push(list);
            break;
          case 'li':
            if (list == null) {
              error = '<li> outside a list';
              return;
            }
            item = [];
            list.items.push({ type: 'listItem', children: item });
            break;
          case 'strong':
          case 'b':
            bold++;
            break;
          case 'em':
          case 'i':
            italic++;
            break;
          case 'br':
            push('\n');
            break;
        }
      },
      ontext(text) {
        if (error != null) return;
        if (list != null && item == null) {
          if (text.trim() !== '') error = 'Text outside a list item';
          return;
        }
        push(text);
      },
      onclosetag(name) {
        switch (name) {
          case 'p':
            if (item == null) paragraph = null;
            break;
          case 'ul':
          case 'ol':
            list = null;
            item = null;
            break;
          case 'li':
            item = null;
            break;
          case 'strong':
          case 'b':
            bold = Math.max(0, bold - 1);
            break;
          case 'em':
          case 'i':
            italic = Math.max(0, italic - 1);
            break;
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true },
  );
  parser.write(html);
  parser.end();
  // The parser callbacks set it; TypeScript does not see that.
  const failure = error as string | null;
  if (failure != null) throw new RichTextNotAllowedError(failure);
  return blocks.filter((block) => (block.type === 'paragraph' ? true : block.items.length > 0));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function runsToHtml(runs: readonly RichTextRun[]): string {
  return runs
    .map((run) => {
      let html = escapeHtml(run.text).replace(/\n/g, '<br>');
      if (run.italic === true) html = `<em>${html}</em>`;
      if (run.bold === true) html = `<strong>${html}</strong>`;
      return html;
    })
    .join('');
}

/** The editor value of a stored text. */
export function richTextToHtml(blocks: readonly RichTextBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type === 'paragraph') return `<p>${runsToHtml(block.children)}</p>`;
      const tag = block.type === 'bulletList' ? 'ul' : 'ol';
      const items = block.items.map((li) => `<li><p>${runsToHtml(li.children)}</p></li>`).join('');
      return `<${tag}>${items}</${tag}>`;
    })
    .join('');
}

/** A text of one plain paragraph. */
export function plainRichText(text: string): RichText {
  return text === '' ? [] : [{ type: 'paragraph', children: [{ text }] }];
}
