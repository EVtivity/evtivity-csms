// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { scanTarget } from '../scan-target';

describe('scanTarget', () => {
  it.each([
    ['https://portal.example.com/charge/CS-0439/1', '/start/CS-0439?evse=1'],
    ['https://portal.example.com/charge/CS-0439', '/start/CS-0439'],
    ['https://portal.example.com/web/charge/CS-0439/2', '/start/CS-0439?evse=2'],
    ['/charge/CS-0439/1', '/start/CS-0439?evse=1'],
    [' CS-0439 ', '/start/CS-0439'],
    // The code on the screen of a station: its password is checked on its own page.
    [
      'https://portal.example.com/qr/CS-1/2/ABCDEFGH/v1?maxcost=5',
      '/qr/CS-1/2/ABCDEFGH/v1?maxcost=5',
    ],
    ['https://portal.example.com/web/qr/CS-1/2/ABCDEFGH/v1', '/qr/CS-1/2/ABCDEFGH/v1'],
    ['https://portal.example.com/qr', null],
    ['https://portal.example.com/', null],
    // Not the code of a charger.
    ['https://shop.example.com/menu/today', null],
    ['https://shop.example.com/menu', null],
    ['WIFI:S:Lobby;T:WPA;P:secret;;', null],
    ['menu/today', null],
    ['', null],
  ])('%s leads to %s', (raw, target) => {
    expect(scanTarget(raw)).toBe(target);
  });
});
