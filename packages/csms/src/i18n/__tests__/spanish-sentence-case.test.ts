// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import csms from '../locales/es.json';

// Read as text: an image build of the CSMS has no portal files to import.
const portal = JSON.parse(
  Object.values(
    import.meta.glob<string>('../../../../portal/src/i18n/locales/es.json', {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  )[0] ?? '{}',
) as object;

// Names, and words of a name that stay as they are.
const NAMES = new Set(
  (
    'Apple Google Pay Maps Stripe Twilio Hologram Hubject Sentry Cloudflare Wasabi Connect Enter Ping ' +
    'Plug Charge Autocharge Charging Station Simulator Local Controller Basic Auth Access Key Secret ' +
    'Noto Sans Serif Plex Peppol Billing Payment Service Gateway Ubuntu Fedora Unión Europea Reino Unido ' +
    'Estados Unidos Mensajes NIST Handbook Wh'
  ).split(' '),
);

function labels(node: object, path = ''): [string, string][] {
  return Object.entries(node).flatMap(([key, value]) =>
    typeof value === 'string' ? [[path + key, value]] : labels(value as object, `${path}${key}.`),
  );
}

// Spanish writes a label like a sentence: only its first word and names have a capital.
describe('Spanish labels', () => {
  it.each([
    ['csms', csms],
    ['portal', portal],
  ])('are in sentence case (%s)', (_app, texts) => {
    const wrong = labels(texts).filter(([key, text]) => {
      const words = text.split(' ');
      if (words.length < 2 || words.length > 8 || /[.:?!;«"„]( |$)/.test(text)) return false;
      if (/countr|timezone|currenc|language|region|placeholder|example/i.test(key)) return false;
      return words.slice(1).some((word, i) => {
        const bare = word.replace(/[(),/]/g, '');
        return (
          /^[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+$/.test(bare) &&
          !NAMES.has(bare) &&
          // The page Settings, as in "desactivados en Configuración".
          !(bare === 'Configuración' && words[i] === 'en') &&
          !['/', '-', '>'].includes(words[i] ?? '') &&
          !/\b(Av|Re|Pág|Mayús)\b/.test(text)
        );
      });
    });
    expect(wrong).toEqual([]);
  });
});
