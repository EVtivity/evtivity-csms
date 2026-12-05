// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import DOMPurify from 'dompurify';
import { LEGAL_HTML_PURIFY_CONFIG, sanitizeLegalHtml } from '@evtivity/lib/legal-html';

/** Operator legal HTML ready to render: the shared policy, then DOMPurify with the same allow list. */
export function safeLegalHtml(html: string): string {
  return DOMPurify.sanitize(sanitizeLegalHtml(html), LEGAL_HTML_PURIFY_CONFIG);
}
