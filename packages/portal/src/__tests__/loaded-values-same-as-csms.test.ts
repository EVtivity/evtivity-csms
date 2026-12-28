// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import csms from '../../../csms/src/hooks/use-loaded-values.ts?raw';
import portal from '../hooks/use-loaded-values.ts?raw';

// The rules of an open form are one text in both apps: a change to one is a change to the other.
it('hooks/use-loaded-values.ts is the same in the portal and the CSMS', () => {
  expect(csms).toContain('export function useLoadedValues');
  expect(portal).toBe(csms);
});
