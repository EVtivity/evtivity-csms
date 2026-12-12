// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A small XML writer for the e-invoice syntaxes: element trees with escaped
 * text and attributes, empty optional elements dropped, two-space indents.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string | null;
}

export type XmlNode = XmlElement | null;

// XML 1.0 allows tab, line feed, carriage return and the printable ranges only.
// eslint-disable-next-line no-control-regex
const INVALID_XML_CHARS = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

export function escapeXml(value: string): string {
  return value
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** An element with child elements; null when it would hold none. */
export function el(name: string, attrs: Record<string, string>, ...children: XmlNode[]): XmlNode;
export function el(name: string, ...children: XmlNode[]): XmlNode;
export function el(name: string, ...rest: Array<XmlNode | Record<string, string>>): XmlNode {
  const first = rest[0];
  const hasAttrs = first != null && !('children' in first);
  const attrs = hasAttrs ? first : {};
  const children = (hasAttrs ? rest.slice(1) : rest) as XmlNode[];
  if (children.every((c) => c == null)) return null;
  return { name, attrs, children, text: null };
}

/** An element with text; null when the text is null or blank. */
export function text(
  name: string,
  value: string | number | null | undefined,
  attrs: Record<string, string> = {},
): XmlNode {
  if (value == null) return null;
  const s = String(value);
  if (s.trim() === '') return null;
  return { name, attrs, children: [], text: s };
}

function attrString(attrs: Record<string, string>): string {
  return Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${escapeXml(v)}"`)
    .join('');
}

function write(node: XmlElement, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth);
  const open = `${pad}<${node.name}${attrString(node.attrs)}`;
  if (node.text != null) {
    out.push(`${open}>${escapeXml(node.text)}</${node.name}>`);
    return;
  }
  out.push(`${open}>`);
  for (const child of node.children) if (child != null) write(child, depth + 1, out);
  out.push(`${pad}</${node.name}>`);
}

/** The document with its XML declaration, UTF-8. */
export function xmlDocument(root: XmlNode): Buffer {
  if (root == null) throw new Error('An e-invoice document needs a root element');
  const out = ['<?xml version="1.0" encoding="UTF-8"?>'];
  write(root, 0, out);
  return Buffer.from(`${out.join('\n')}\n`, 'utf8');
}

/** Cents as a decimal amount with two places ("-12.30"). */
export function amount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return `${sign}${String(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
}

/** A percentage without float noise ("19", "7.5"). */
export function percent(value: number): string {
  return String(Math.round(value * 10_000) / 10_000);
}
