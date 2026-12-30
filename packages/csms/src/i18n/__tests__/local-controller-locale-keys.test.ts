// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The local controller pages, the station join action and their error codes have every text in
// all five languages, with the same interpolation variables as English.

import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import de from '../locales/de.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTW from '../locales/zh-TW.json';

const OTHER_LOCALES: Record<string, unknown> = { de, es, zh, 'zh-TW': zhTW };

const ROOTS = [
  'localControllers',
  'nav.localControllers',
  'errors.LOCAL_CONTROLLER_NOT_FOUND',
  'errors.LOCAL_CONTROLLER_DNS_NAME_INVALID',
  'errors.LOCAL_CONTROLLER_DNS_NAME_TAKEN',
  'errors.LOCAL_CONTROLLER_DNS_SUFFIX_INVALID',
  'errors.LOCAL_CONTROLLER_FULL',
  'errors.LOCAL_CONTROLLER_IN_USE',
  'errors.LOCAL_CONTROLLER_MEMBER_INVALID',
  'errors.LOCAL_CONTROLLER_MEMBER_OUTSIDE_PANEL',
  'errors.LOCAL_CONTROLLER_MEMBER_TAKEN',
  'errors.LOCAL_CONTROLLER_PACKAGE_MISSING',
  'errors.LOCAL_CONTROLLER_CIRCUIT_INVALID',
  'errors.LOCAL_CONTROLLER_COMMAND_REFUSED',
  'errors.LOCAL_CONTROLLER_DELEGATION_INVALID',
  'errors.LOCAL_CONTROLLER_DISABLED',
  'errors.LOCAL_CONTROLLER_STRATEGY_UNSUPPORTED',
  'errors.LOCAL_CONTROLLER_VERSION_UNSUPPORTED',
  'errors.LOCAL_CONTROLLER_EXTENSION_UNSUPPORTED',
  'errors.LOCAL_CONTROLLER_CA_NOT_CONFIGURED',
  'settings.localControllerCa',
];

function lookup(messages: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node != null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      messages,
    );
}

function leaves(node: unknown, prefix: string): Array<[string, string]> {
  if (typeof node === 'string') return [[prefix, node]];
  if (node == null || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, `${prefix}.${key}`),
  );
}

function variables(text: string): string[] {
  return [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1] ?? '').sort();
}

describe('Local controller locale keys', () => {
  for (const root of ROOTS) {
    const english = leaves(lookup(en, root), root);

    it(`has English texts under ${root}`, () => {
      expect(english.length).toBeGreaterThan(0);
    });

    for (const [lang, messages] of Object.entries(OTHER_LOCALES)) {
      it(`has every ${root} text in ${lang} with the same variables`, () => {
        for (const [key, text] of english) {
          const translated = lookup(messages, key);
          expect(typeof translated, `${lang} ${key}`).toBe('string');
          expect((translated as string).trim(), `${lang} ${key}`).not.toBe('');
          expect(variables(translated as string), `${lang} ${key}`).toEqual(variables(text));
        }
        expect(leaves(lookup(messages, root), root).length, `${lang} ${root}`).toBe(english.length);
      });
    }
  }
});

// Wording guards for the local controller texts (owner fix 2026-12-15).
const WORDING_ROOTS = [
  ...ROOTS,
  'settings.localController',
  'firmwareCampaigns.serveFromLocalController',
  'firmwareCampaigns.serveFromLocalControllerHelp',
  'firmwareCampaigns.firmwareChecksumHelp',
  'firmwareCampaigns.publicationsTitle',
  'firmwareCampaigns.publicationsDescription',
  'firmwareCampaigns.publicationController',
];

function wordingLeaves(messages: unknown): Array<[string, string]> {
  return WORDING_ROOTS.flatMap((root) => leaves(lookup(messages, root), root));
}

describe('Local controller wording', () => {
  it('names a station 充電樁 / 充电桩 in zh-TW and zh, never 充電站 / 充电站', () => {
    // 充電站 / 充电站 is a site; these are the phrases that named a station.
    const stationAsSite: Record<string, RegExp> = {
      'zh-TW': /成員充電站|充電站(上安裝|必須信任|會拒絕|連線控制器)|使充電站|控制器的充電站/,
      zh: /成员充电站|充电站(上安装|必须信任|会拒绝|连接控制器)|使充电站|控制器的充电站/,
    };
    for (const [lang, pattern] of Object.entries(stationAsSite)) {
      for (const [key, text] of wordingLeaves(OTHER_LOCALES[lang])) {
        expect(text, `${lang} ${key}`).not.toMatch(pattern);
      }
    }
  });

  it('uses Taiwan wording in zh-TW (識別碼 for identity, no simplified characters)', () => {
    for (const [key, text] of wordingLeaves(zhTW)) {
      expect(text, `zh-TW ${key}`).not.toMatch(/標識|启动/);
    }
  });

  it('points to Settings with the Spanish menu word Configuración', () => {
    const settingsLabel = lookup(es, 'nav.settings') as string;
    expect(settingsLabel).toBe('Configuración');
    for (const [key, text] of wordingLeaves(es)) {
      expect(text, `es ${key}`).not.toMatch(/\bAjustes\b/);
    }
    expect(lookup(es, 'errors.LOCAL_CONTROLLER_CA_NOT_CONFIGURED')).toContain(settingsLabel);
  });

  it('writes Spanish labels in sentence case', () => {
    // A label: no sentence punctuation. Every word after the first starts lowercase unless it is
    // an acronym or protocol name (CSMS, CA, OCPP, DNS, PEM, URL) or the product name EVtivity.
    // Error texts are sentences that may name a menu (Configuración), so they are skipped.
    for (const [key, text] of wordingLeaves(es)) {
      if (key.startsWith('errors.') || /[.:;?!]/.test(text)) continue;
      const words = text
        .replace(/\{\{\s*\w+\s*\}\}/g, '')
        .split(/\s+/)
        .slice(1);
      for (const word of words) {
        if (/^[A-Z0-9]{2,}\b/.test(word) || /^\(?[A-Z0-9]{2,}\)?$/.test(word)) continue;
        if (word === 'EVtivity') continue;
        expect(word, `es ${key}: ${text}`).not.toMatch(/^[A-ZÁÉÍÓÚÑ]/);
      }
    }
  });

  it('says lokaler Controller in German, not the English Local Controller', () => {
    for (const [key, text] of wordingLeaves(de)) {
      expect(text, `de ${key}`).not.toMatch(/Local Controller/);
    }
  });
});

describe('Certificate type labels', () => {
  const TYPES = [
    'V2GRootCertificate',
    'MORootCertificate',
    'CSMSRootCertificate',
    'ManufacturerRootCertificate',
  ];

  it('has every certificate type label in all five languages', () => {
    for (const [lang, messages] of Object.entries({ en, ...OTHER_LOCALES })) {
      for (const type of TYPES) {
        const label = lookup(messages, `pnc.certificateTypes.${type}`);
        expect(typeof label, `${lang} ${type}`).toBe('string');
        expect((label as string).trim(), `${lang} ${type}`).not.toBe('');
      }
    }
  });

  it('uses the CSMS root certificate term of the local controller CA texts', () => {
    expect(lookup(de, 'pnc.certificateTypes.CSMSRootCertificate')).toBe('CSMS-Stammzertifikat');
    expect(lookup(zhTW, 'pnc.certificateTypes.CSMSRootCertificate')).toBe('CSMS 根憑證');
    expect(lookup(zh, 'pnc.certificateTypes.CSMSRootCertificate')).toBe('CSMS 根证书');
    for (const [lang, messages] of Object.entries({ de, zh, 'zh-TW': zhTW })) {
      const term = lookup(messages, 'pnc.certificateTypes.CSMSRootCertificate') as string;
      expect(lookup(messages, 'settings.localControllerCa.trustHint'), lang).toContain(term);
    }
  });
});
