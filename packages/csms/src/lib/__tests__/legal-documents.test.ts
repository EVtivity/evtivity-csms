// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { isValidLegalDocumentKey } from '@evtivity/lib/legal-documents';
import {
  editorStartTexts,
  legalAuditField,
  legalDocumentForSub,
  legalDocumentName,
  legalDocumentNameOfKey,
  legalDocumentWarnings,
  legalKeyFromName,
  moveLegalDocumentKey,
  suggestLegalKey,
  type LegalDocumentDetail,
} from '../legal-documents';

const DOCS = [{ key: 'terms_of_service' }, { key: 'privacy_policy' }, { key: 'charging-rules' }];

const CUSTOM: LegalDocumentDetail = {
  id: 'ldc_0000000000ab',
  key: 'charging-rules',
  names: { en: 'Charging Rules', de: 'Laderegeln' },
  system: false,
  sortOrder: 2,
  archivedAt: null,
  requirement: 'none',
  currentVersion: null,
  currentPublishedAt: null,
  hasDraft: false,
  draft: null,
  draftUpdatedAt: null,
  current: null,
  template: null,
};

describe('legalDocumentForSub', () => {
  it('opens a document by its key and the system documents by their old sub values', () => {
    expect(legalDocumentForSub('charging-rules', DOCS)?.key).toBe('charging-rules');
    expect(legalDocumentForSub('terms', DOCS)?.key).toBe('terms_of_service');
    expect(legalDocumentForSub('privacy', DOCS)?.key).toBe('privacy_policy');
    expect(legalDocumentForSub('', DOCS)).toBeNull();
    expect(legalDocumentForSub('unknown', DOCS)).toBeNull();
  });

  it('prefers a document whose key is an old sub value', () => {
    expect(legalDocumentForSub('terms', [...DOCS, { key: 'terms' }])?.key).toBe('terms');
  });
});

describe('legalKeyFromName', () => {
  it('suggests a valid key from the English name', () => {
    expect(legalKeyFromName('Charging Rules')).toBe('charging-rules');
    expect(legalKeyFromName('  Café & Parking: 2026 ')).toBe('cafe-parking-2026');
    expect(legalKeyFromName('2026 House Rules')).toBe('house-rules');
    expect(isValidLegalDocumentKey(legalKeyFromName('Charging Rules'))).toBe(true);
    expect(legalKeyFromName('a'.repeat(60))).toHaveLength(48);
    expect(legalKeyFromName('!!!')).toBe('');
  });

  it('never suggests the public path of a system document (case 690)', () => {
    expect(legalKeyFromName('Terms of Service')).toBe('terms-of-service-2');
    expect(legalKeyFromName('Privacy Policy')).toBe('privacy-policy-2');
    for (const name of ['Terms of Service', 'Privacy Policy']) {
      expect(isValidLegalDocumentKey(legalKeyFromName(name))).toBe(true);
    }
  });
});

describe('moveLegalDocumentKey', () => {
  it('moves one key and keeps every other key once', () => {
    const keys = DOCS.map((d) => d.key);
    expect(moveLegalDocumentKey(keys, 'charging-rules', -1)).toEqual([
      'terms_of_service',
      'charging-rules',
      'privacy_policy',
    ]);
    expect(moveLegalDocumentKey(keys, 'terms_of_service', 1)).toEqual([
      'privacy_policy',
      'terms_of_service',
      'charging-rules',
    ]);
    expect(moveLegalDocumentKey(keys, 'terms_of_service', -1)).toBeNull();
    expect(moveLegalDocumentKey(keys, 'charging-rules', 1)).toBeNull();
  });
});

describe('names', () => {
  it('reads the name in the UI language, else English, else the first, else the key', () => {
    expect(legalDocumentName(CUSTOM.names, 'de', CUSTOM.key)).toBe('Laderegeln');
    expect(legalDocumentName(CUSTOM.names, 'es', CUSTOM.key)).toBe('Charging Rules');
    expect(legalDocumentName({ zh: '充电规则' }, 'fr', 'rules')).toBe('充电规则');
    expect(legalDocumentName({}, 'de', 'rules')).toBe('rules');
    expect(legalDocumentNameOfKey('privacy_policy', 'de')).toBe('Datenschutzerklärung');
    expect(legalDocumentNameOfKey('charging-rules', 'de')).toBe('charging-rules');
    // An audit row that carries the names shows them.
    expect(legalDocumentNameOfKey('charging-rules', 'de', { de: 'Laderegeln' })).toBe('Laderegeln');
  });
});

describe('suggestLegalKey', () => {
  it('suggests the slug of a Latin name and document-<n> for a name without one', () => {
    expect(suggestLegalKey('', [])).toBe('');
    expect(suggestLegalKey('Laderegeln', [])).toBe('laderegeln');
    expect(suggestLegalKey('充电规则', [])).toBe('document-1');
    expect(suggestLegalKey('充電規則', ['document-1', 'document-2'])).toBe('document-3');
    expect(suggestLegalKey('!!!', ['document-2'])).toBe('document-1');
    expect(isValidLegalDocumentKey(suggestLegalKey('利用規約', []))).toBe(true);
  });
});

describe('a custom document', () => {
  it('starts the editor from empty texts and warns that drivers do not see it', () => {
    expect(editorStartTexts(CUSTOM)).toEqual({});
    expect(legalDocumentWarnings(CUSTOM)).toEqual([{ kind: 'unpublished' }]);
    expect(legalDocumentWarnings({ ...CUSTOM, system: true, template: {} })).toEqual([
      { kind: 'template' },
    ]);
  });
});

describe('legalAuditField', () => {
  it('names the field of each document action', () => {
    expect(legalAuditField('document_created')).toBe('key');
    expect(legalAuditField('document_renamed')).toBe('names');
    expect(legalAuditField('document_reordered')).toBe('sortOrder');
    expect(legalAuditField('document_archived')).toBe('archivedAt');
    expect(legalAuditField('document_unarchived')).toBe('sortOrder');
    expect(legalAuditField('requirement_changed')).toBe('requirement');
  });
});
