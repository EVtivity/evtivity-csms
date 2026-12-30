// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

// Every CSMS source file except tests.
const SOURCES = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

// The settings-level view, edit and create pages: each draws its header and outer
// wrapper through the shared DetailPage, so it has the same padding as Settings.
const DETAIL_PAGES = [
  'ConfigTemplateCreate',
  'ConfigTemplateDetail',
  'ConfigTemplatePushDetail',
  'FirmwareCampaignCreate',
  'FirmwareCampaignDetail',
  'FirmwareCampaignProgressDetail',
  'InvoiceTemplateDetail',
  'InvoiceTemplateNew',
  'LegalDocumentDetail',
  'LegalDocumentVersion',
  'SmartChargingPushDetail',
  'SmartChargingTemplateCreate',
  'SmartChargingTemplateDetail',
];

// The layout's main pads every page; only it may set the page padding.
const LAYOUT = '../../components/Layout.tsx';
const PAGE_PADDING = /(?:^|[\s"'`])px-4 py-4 (?:md|lg):px-6/;

function source(page: string): string {
  const text = SOURCES[`../../pages/${page}.tsx`];
  if (text == null) throw new Error(`page ${page} not found`);
  return text;
}

describe('detail page shell', () => {
  it.each(DETAIL_PAGES)('%s renders through DetailPage', (page) => {
    const text = source(page);
    expect(text).toContain("import { DetailPage } from '@/components/ui/detail-page';");
    expect(text).toMatch(/<DetailPage\b/);
    expect(text).not.toContain("from '@/components/back-button'");
  });

  // `DetailPage` and `DetailLoadError` need `backTo` or `backForceTo` (their types); a Back button
  // beside them could leave the parent out.
  it('draws Back through DetailPage, and goes back in the history only in BackButton', () => {
    const files = (pattern: RegExp): string[] =>
      Object.entries(SOURCES)
        .filter(([, text]) => pattern.test(text))
        .map(([file]) => file);
    expect(files(/<BackButton\b/)).toEqual(['../../components/ui/detail-page.tsx']);
    expect(files(/navigate\(-\d|history\.(back|go)\(/)).toEqual([
      '../../components/back-button.tsx',
    ]);
  });

  it('leaves the page padding to the layout', () => {
    expect(SOURCES[LAYOUT]).toMatch(PAGE_PADDING);
    const padded = Object.entries(SOURCES)
      .filter(([file, text]) => file !== LAYOUT && PAGE_PADDING.test(text))
      .map(([file]) => file);
    expect(padded).toEqual([]);
  });
});
