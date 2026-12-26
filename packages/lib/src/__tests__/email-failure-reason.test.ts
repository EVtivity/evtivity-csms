// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { once } from 'node:events';
import net from 'node:net';
import nodemailer from 'nodemailer';
import { afterEach, describe, expect, it } from 'vitest';
import { emailFailureReason, smtpTransportOptions } from '../notification-dispatch.js';

// Real nodemailer errors against small local servers, so a new nodemailer that renames its codes
// fails here.
const servers: net.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function mailServer(
  replies: { greeting?: string; auth?: string; rcpt?: string } = {},
): Promise<number> {
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.write(`${replies.greeting ?? '220 test'}\r\n`);
    socket.on('data', (data) => {
      const line = data.toString().toUpperCase();
      if (line.startsWith('EHLO')) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
      else if (line.startsWith('AUTH')) socket.write(`${replies.auth ?? '235 ok'}\r\n`);
      else if (line.startsWith('RCPT')) socket.write(`${replies.rcpt ?? '250 ok'}\r\n`);
      else socket.write('250 ok\r\n');
    });
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as net.AddressInfo).port;
}

async function reasonOf(host: string, port: number, secure = false): Promise<string> {
  const transport = nodemailer.createTransport({
    ...smtpTransportOptions({ host, port, username: 'mailer', password: 'secret' }),
    secure,
  });
  try {
    await transport.sendMail({ from: 'a@example.com', to: 'b@example.com', text: 'x' });
    return 'sent';
  } catch (err) {
    return emailFailureReason(err);
  }
}

describe('emailFailureReason', () => {
  it('names a login the server refuses', async () => {
    expect(await reasonOf('127.0.0.1', await mailServer({ auth: '535 bad' }))).toBe('login');
  });

  it('names a refused address', async () => {
    expect(await reasonOf('127.0.0.1', await mailServer({ rcpt: '550 unknown' }))).toBe('address');
  });

  // One reason for all of them, so a test email cannot probe the internal network (case 710).
  it('does not tell a closed port, a foreign server and failed encryption apart', async () => {
    expect(await reasonOf('127.0.0.1', 1)).toBe('connection');
    expect(await reasonOf('127.0.0.1', await mailServer({ greeting: 'SSH-2.0-test' }))).toBe(
      'connection',
    );
    expect(await reasonOf('127.0.0.1', await mailServer(), true)).toBe('connection');
  });

  it.each<[string, unknown]>([
    ['an unknown host', { code: 'EDNS', message: 'getaddrinfo ENOTFOUND smtp.invalid' }],
    ['a timeout', { code: 'ETIMEDOUT', message: 'Connection timeout' }],
    ['a plain error', new Error('boom')],
    ['no error object', 'boom'],
    ['nothing', undefined],
  ])('counts %s as no connection', (_name, err) => {
    expect(emailFailureReason(err)).toBe('connection');
  });
});
