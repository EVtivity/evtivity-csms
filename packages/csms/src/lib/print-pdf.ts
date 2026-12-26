// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

const FRAME_TEST_ID = 'pdf-print-frame';

/** Removes the frame of the last print and frees its file (the next print, sign-out). */
export function removePrintedPdf(): void {
  const previous = document.querySelector<HTMLIFrameElement>(
    `iframe[data-testid="${FRAME_TEST_ID}"]`,
  );
  if (previous == null) return;
  URL.revokeObjectURL(previous.src);
  previous.remove();
}

/**
 * Opens the print dialog for a PDF: the file loads into a hidden frame and the
 * frame prints itself, so the paper copy is the PDF and not the page. The frame
 * of an earlier print stays until the next one or the sign-out, since removing it while the
 * dialog is open cancels the print in some browsers. The file always loads as
 * application/pdf, whatever type the response claimed, so the frame can never
 * run a same-origin HTML document. The CSP frame-src allows blob: for it.
 */
export function printPdf(pdf: Blob): void {
  removePrintedPdf();
  const frame = document.createElement('iframe');
  frame.dataset['testid'] = FRAME_TEST_ID;
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.position = 'fixed';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.addEventListener('load', () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  });
  frame.src = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
  document.body.appendChild(frame);
}
