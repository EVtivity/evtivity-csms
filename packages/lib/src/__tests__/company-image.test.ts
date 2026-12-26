// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeCompanyImage, normalizeQrCodeIcon } from '../company-image.js';
import { MAX_PDF_LOGO_BYTES } from '../pdf-branding.js';

const uri = (mime: string, data: Buffer | string): string =>
  `data:${mime};base64,${Buffer.from(data).toString('base64')}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:red}</style><rect class="a"/></svg>';

describe('normalizeCompanyImage', () => {
  it('keeps a picture as uploaded, its styles included', () => {
    for (const good of [
      uri('image/png', PNG),
      uri('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
      uri('image/webp', 'RIFF0000WEBPVP8 '),
      uri('image/svg+xml', SVG),
      uri('image/svg+xml', `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">${SVG}`),
      'https://cdn.example.com/logo.png',
      '',
    ]) {
      expect(normalizeCompanyImage(good)).toBe(good);
    }
  });

  it('refuses a file that is not the picture its name says', () => {
    for (const bad of [
      uri('image/png', '<html><script>alert(1)</script></html>'),
      uri('image/svg+xml', '<html></html>'),
      uri('text/html', PNG),
      uri('image/png', ''),
      uri('image/png', Buffer.concat([PNG, Buffer.alloc(MAX_PDF_LOGO_BYTES)])),
      'javascript:alert(1)',
      'nonsense',
      7,
    ]) {
      expect(normalizeCompanyImage(bad)).toBeNull();
    }
  });
});

describe('normalizeQrCodeIcon', () => {
  it('takes an SVG drawing or nothing', () => {
    expect(normalizeQrCodeIcon(` ${SVG} `)).toBe(SVG);
    expect(normalizeQrCodeIcon('')).toBe('');
    expect(normalizeQrCodeIcon('<svg><unclosed></svg>')).toBeNull();
    expect(normalizeQrCodeIcon('<!DOCTYPE svg [<!ENTITY x "y">]><svg/>')).toBeNull();
  });

  it('takes the default icon of the dashboard and the seeded pictures', () => {
    const file = new URL('../../../csms/public/evtivity-logo.svg', import.meta.url);
    expect(normalizeQrCodeIcon(readFileSync(file, 'utf8'))).not.toBeNull();
    const animated = new URL('../../../csms/public/evtivity-logo-animated.svg', import.meta.url);
    expect(normalizeCompanyImage(uri('image/svg+xml', readFileSync(animated)))).not.toBeNull();
  });
});
