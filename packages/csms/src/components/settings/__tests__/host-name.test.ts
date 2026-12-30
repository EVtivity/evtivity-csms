// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { hostNameError } from '../host-name';

const t = ((key: string) => key) as unknown as TFunction;

it.each(['', 'mail.example.com', ' ftp ', '10.0.0.5', '2001:db8::1', '[2001:db8::1]'])(
  'takes %j as a host',
  (host) => {
    expect(hostNameError(host, t)).toBeUndefined();
  },
);

it.each(['https://mail.example.com', 'mail.example.com/x', 'mail.example.com:587', 'a b'])(
  'says for %j that only the name belongs there',
  (host) => {
    expect(hostNameError(host, t)).toBe('validation.hostName');
  },
);
