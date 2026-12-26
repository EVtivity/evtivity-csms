// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

// Finding F10: start.ts opened the station port before the projections
// listened, so messages in between were answered and lost. start.ts runs on
// import, so the order is read from its source.
describe('OCPP server start order', () => {
  const source = readFileSync(new URL('../start.ts', import.meta.url), 'utf-8');
  const body = source.slice(source.indexOf('async function start()'));
  const open = body.indexOf('await server.start(');

  it.each([
    'initJobQueues(',
    'setCsmsEventPublisher(',
    'server.useKnownGoodStore(',
    '.setRegistry(registry, instanceId)',
    'registerProjections(',
    'await commandListener.start()',
    'await server.subscribeStationAuthInvalidation(',
    'await subscribeSessionEndRequests(',
  ])('%s runs before the station port opens', (step) => {
    const at = body.indexOf(step);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(open);
  });
});
