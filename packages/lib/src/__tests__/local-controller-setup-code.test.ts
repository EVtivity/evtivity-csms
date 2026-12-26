// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  localControllerSetupCodeHash,
  newLocalControllerSetupCode,
} from '../local-controller-setup-code.js';

describe('Local Controller setup codes', () => {
  it('are new each time and read back however they are typed', () => {
    const codes = Array.from({ length: 200 }, newLocalControllerSetupCode);
    expect(new Set(codes).size).toBe(200);
    for (const code of codes) {
      expect(code).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}-[0-9A-HJKMNP-TV-Z]{6}$/,
      );
      const hash = localControllerSetupCodeHash(code);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(localControllerSetupCodeHash(` ${code.toLowerCase().replaceAll('-', ' ')} `)).toBe(
        hash,
      );
      expect(localControllerSetupCodeHash(code.replaceAll('0', 'o').replaceAll('1', 'l'))).toBe(
        hash,
      );
    }
  });

  it('refuses text that is no code', () => {
    for (const text of ['', 'ABC', 'U'.repeat(26), '0'.repeat(27), "0' OR 1=1"]) {
      expect(localControllerSetupCodeHash(text)).toBeNull();
    }
  });
});
