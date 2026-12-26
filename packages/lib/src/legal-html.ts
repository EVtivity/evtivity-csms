// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Parser } from 'htmlparser2';

/**
 * The one policy for operator legal document HTML: text and structure only.
 * No forms, inputs, buttons, embedded content, scripts, styles or event
 * handlers; links only to http, https and mailto. The API stores and serves
 * the sanitized text, and the portal and CSMS sanitize again at every render.
 * Browser-safe (`@evtivity/lib/legal-html`).
 */

export const LEGAL_HTML_ALLOWED_TAGS: readonly string[] = [
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'sub',
  'sup',
  'code',
  'pre',
  'span',
  'div',
  'blockquote',
  'ul',
  'ol',
  'li',
  'a',
  'table',
  'caption',
  'colgroup',
  'col',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
];

export const LEGAL_HTML_ALLOWED_ATTRIBUTES: readonly string[] = [
  'href',
  'colspan',
  'rowspan',
  'start',
];

/** Link targets a legal text may use. */
export const LEGAL_HTML_ALLOWED_URI = /^(?:https?|mailto):/i;

/** The same policy as DOMPurify options, for the browser render. */
export const LEGAL_HTML_PURIFY_CONFIG = {
  ALLOWED_TAGS: [...LEGAL_HTML_ALLOWED_TAGS],
  ALLOWED_ATTR: [...LEGAL_HTML_ALLOWED_ATTRIBUTES],
  ALLOWED_URI_REGEXP: LEGAL_HTML_ALLOWED_URI,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ADD_FORBID_CONTENTS: ['textarea', 'select', 'option', 'optgroup', 'button', 'datalist'],
};

const ALLOWED_TAGS = new Set(LEGAL_HTML_ALLOWED_TAGS);
const VOID_TAGS = new Set(['br', 'hr', 'col']);
const NUMBER_ATTRIBUTES = new Set(['colspan', 'rowspan', 'start']);

// Elements whose content is never text a reader sees on the web: dropped with
// everything inside them, so every client shows the same visible text.
const DROPPED_WITH_CONTENT = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'title',
  'head',
  'textarea',
  'select',
  'option',
  'optgroup',
  'datalist',
  'button',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'canvas',
  'audio',
  'video',
  'xmp',
  'plaintext',
]);

const HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isHidden(attribs: Record<string, string>): boolean {
  if (Object.hasOwn(attribs, 'hidden')) return true;
  const style = attribs['style'];
  return style != null && HIDDEN_STYLE.test(style);
}

/** A link target the policy allows; control characters and spaces cannot hide a scheme. */
export function isAllowedLegalHref(href: string): boolean {
  // eslint-disable-next-line no-control-regex
  return LEGAL_HTML_ALLOWED_URI.test(href.replace(/[\u0000- \u007f]/g, ''));
}

function allowedAttributes(name: string, attribs: Record<string, string>): string {
  let out = '';
  for (const attr of LEGAL_HTML_ALLOWED_ATTRIBUTES) {
    const value = attribs[attr];
    if (value == null) continue;
    if (attr === 'href') {
      if (name !== 'a' || !isAllowedLegalHref(value)) continue;
    } else if (NUMBER_ATTRIBUTES.has(attr)) {
      if (!/^\d{1,4}$/.test(value.trim())) continue;
      if (attr === 'start' ? name !== 'ol' : name !== 'td' && name !== 'th') continue;
    }
    out += ` ${attr}="${escapeHtml(value.trim())}"`;
  }
  return out;
}

/** One pass of {@link sanitizeLegalHtml}. */
function rebuildLegalHtml(html: string): string {
  let out = '';
  let dropDepth = 0;
  const stack: { emitted: boolean; dropped: boolean; name: string }[] = [];
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const dropped = dropDepth > 0 || DROPPED_WITH_CONTENT.has(name) || isHidden(attribs);
        if (dropped) dropDepth += 1;
        const emitted = !dropped && ALLOWED_TAGS.has(name);
        if (emitted) out += `<${name}${allowedAttributes(name, attribs)}>`;
        stack.push({ emitted, dropped, name });
      },
      ontext(text) {
        if (dropDepth === 0) out += escapeHtml(text);
      },
      onclosetag() {
        const entry = stack.pop();
        if (entry == null) return;
        if (entry.dropped) dropDepth -= 1;
        if (entry.emitted && !VOID_TAGS.has(entry.name)) out += `</${entry.name}>`;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  return out;
}

/**
 * The legal text with only the allowed elements and attributes, rebuilt from
 * the parsed document with every text and attribute escaped. Hidden content
 * (the elements above, `hidden`, `display: none`, `visibility: hidden`) is
 * dropped with its children. Idempotent: a second pass closes what stands
 * nested only because the element between the two was left out, such as a link
 * in a form inside a link.
 */
export function sanitizeLegalHtml(html: string): string {
  return rebuildLegalHtml(rebuildLegalHtml(html));
}

/** Every language of the texts sanitized; a text that becomes blank is left out. */
export function sanitizeLegalTexts<T extends Partial<Record<string, string>>>(texts: T): T {
  const out: Partial<Record<string, string>> = {};
  for (const [lang, text] of Object.entries(texts)) {
    if (typeof text !== 'string') continue;
    const clean = sanitizeLegalHtml(text);
    if (clean.trim() !== '') out[lang] = clean;
  }
  return out as T;
}
