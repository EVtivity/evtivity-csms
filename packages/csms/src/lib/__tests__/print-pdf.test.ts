// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import securityHeaders from '../../../nginx-security-headers.conf?raw';
import { printPdf } from '../print-pdf';

const frames = (): HTMLIFrameElement[] =>
  Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-testid="pdf-print-frame"]'));

beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    n += 1;
    return `blob:pdf-${String(n)}`;
  });
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  for (const frame of frames()) frame.remove();
});

describe('printPdf', () => {
  it('loads the PDF into a hidden frame and prints the frame, not the page', () => {
    const pagePrint = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    printPdf(new Blob(['%PDF'], { type: 'application/pdf' }));
    const [frame] = frames();
    expect(frame).toBeDefined();
    if (frame == null) return;
    expect(frame.src).toBe('blob:pdf-1');
    expect(frame.getAttribute('aria-hidden')).toBe('true');
    expect(frame.style.width).toBe('0px');
    const framePrint = vi.fn();
    const frameFocus = vi.fn();
    Object.defineProperty(frame, 'contentWindow', {
      value: { print: framePrint, focus: frameFocus },
    });
    frame.dispatchEvent(new Event('load'));
    expect(framePrint).toHaveBeenCalledTimes(1);
    expect(pagePrint).not.toHaveBeenCalled();
    pagePrint.mockRestore();
  });

  it('replaces the frame of an earlier print and frees its file', () => {
    printPdf(new Blob(['a']));
    printPdf(new Blob(['b']));
    expect(frames().map((f) => f.src)).toEqual(['blob:pdf-2']);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pdf-1');
  });

  // Security review AF-I1, OE-I1: a response typed text/html never loads as HTML.
  it('loads the frame as an application/pdf file whatever type it was given', () => {
    printPdf(new Blob(['<script>alert(1)</script>'], { type: 'text/html' }));
    const [file] = vi.mocked(URL.createObjectURL).mock.calls[0] ?? [];
    expect(file).toBeInstanceOf(Blob);
    expect((file as Blob).type).toBe('application/pdf');
  });

  // Security review AUTH-I2: the CSMS CSP refused the blob: frame, so Print did nothing.
  it('prints through a blob: frame the CSMS CSP allows', () => {
    URL.createObjectURL = vi.fn(() => 'blob:https://csms.example/1');
    printPdf(new Blob(['%PDF'], { type: 'application/pdf' }));
    expect(frames()[0]?.src.startsWith('blob:')).toBe(true);
    const frameSrc = /frame-src ([^;]*);/.exec(securityHeaders)?.[1]?.split(' ') ?? [];
    expect(frameSrc).toContain('blob:');
  });
});
