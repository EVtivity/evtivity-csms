// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '@evtivity/lib';
import type { HandlerContext } from '../server/middleware/pipeline.js';

const { renderTemplate } = vi.hoisted(() => ({ renderTemplate: vi.fn() }));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  getNotificationSettings: () =>
    Promise.resolve({ smtp: null, twilio: null, emailWrapperTemplate: null }),
  logNotification: vi.fn(),
  recordNotificationAttempt: vi.fn(),
  renderTemplate,
}));

const { handleAuthorize: authorize16 } = await import('../handlers/v1_6/authorize.handler.js');
const { handleAuthorize: authorize21 } = await import('../handlers/v2_1/authorize.handler.js');
const { dispatchOcppNotification } = await import('../server/notification-dispatcher.js');

const NUMBER = '04A2B3C4D5E680';

/** The event a handler publishes: the handler stops there, nothing after it is needed. */
async function publishedBy(
  handler: typeof authorize16,
  payload: Record<string, unknown>,
): Promise<DomainEvent> {
  const publish = vi.fn<(event: DomainEvent) => Promise<void>>(() =>
    Promise.reject(new Error('published')),
  );
  const ctx = {
    stationId: 'CS-001',
    stationDbId: 'sta_1',
    payload,
    logger: { info: vi.fn() },
    eventBus: { publish },
  };
  await expect(handler(ctx as unknown as HandlerContext)).rejects.toThrow('published');
  const event = publish.mock.lastCall?.[0];
  if (event == null) throw new Error('no event');
  return event;
}

describe('the notice of an Authorize (security case 952)', () => {
  it.each([
    ['1.6', authorize16, { idTag: NUMBER }],
    ['2.1', authorize21, { idToken: { idToken: NUMBER, type: 'ISO14443' } }],
  ] as const)(
    'names the station and the RFID card number under no name, OCPP %s',
    async (_version, handler, payload) => {
      const event = await publishedBy(handler, payload);
      renderTemplate.mockResolvedValue({ subject: 'Test', body: 'Body' });
      const setting = {
        event_type: 'ocpp.Authorize',
        recipient: 'ops@test.com',
        channel: 'email',
        template_html: null,
        language: 'en',
      };
      const sql = vi.fn((strings: TemplateStringsArray) =>
        Promise.resolve(strings.join('').includes('event_settings') ? [setting] : []),
      );
      await dispatchOcppNotification(sql as never, event);
      const variables: unknown = renderTemplate.mock.lastCall?.[3];
      expect(variables).toMatchObject({ stationId: 'CS-001', idToken: '••••E680' });
      expect(JSON.stringify(variables)).not.toContain(NUMBER);
    },
  );
});
