// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { VDV463_PATH } from '@evtivity/lib/vdv463';
import { depotWebSocketUrl } from '../depot-system-types';
import config from '../../../../nginx.dev.conf?raw';

describe('the web address of the bus depot interface', () => {
  it('is wss on the API host behind https, and ws on a stack without TLS', () => {
    expect(depotWebSocketUrl('https://api.example.com', VDV463_PATH)).toBe(
      'wss://api.example.com/vdv463',
    );
    // Docker Compose: no API address of its own, the dashboard's nginx passes it on.
    expect(depotWebSocketUrl('', VDV463_PATH)).toBe(
      `${window.location.origin.replace(/^http/, 'ws')}/vdv463`,
    );
    expect(depotWebSocketUrl('http://192.168.1.5:7102', VDV463_PATH)).toBe(
      'ws://192.168.1.5:7102/vdv463',
    );
  });

  it('reaches the API through the nginx of Docker Compose, as a WebSocket', () => {
    const block = /location ~ (\S+) \{([^}]*)\}/.exec(
      config.slice(config.indexOf('# The bus depot interface')),
    );
    expect(new RegExp(block?.[1] ?? '$^').test(VDV463_PATH)).toBe(true);
    expect(new RegExp(block?.[1] ?? '$^').test(`${VDV463_PATH}/other`)).toBe(false);
    expect(block?.[2]).toContain('http://api:7102');
    expect(block?.[2]).toContain('proxy_set_header Upgrade $http_upgrade;');
  });
});
