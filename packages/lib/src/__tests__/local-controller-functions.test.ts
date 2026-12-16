// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCAL_CONTROLLER_FUNCTIONS,
  localControllerFunctionsValue,
  parseLocalControllerFunctions,
} from '../local-controller-functions.js';

describe('local controller functions', () => {
  it('gives a new controller the offline functions, never Proxy', () => {
    expect(localControllerFunctionsValue(DEFAULT_LOCAL_CONTROLLER_FUNCTIONS)).toBe(
      'AuthorizationCache,LocalAuthorizationList',
    );
  });

  it('writes the value in one order whatever order it is given in', () => {
    expect(localControllerFunctionsValue(['LocalAuthorizationList', 'AuthorizationCache'])).toBe(
      'AuthorizationCache,LocalAuthorizationList',
    );
    expect(localControllerFunctionsValue(['Proxy'])).toBe('Proxy');
  });

  it('refuses an empty set, an unknown name and Proxy with another function', () => {
    expect(localControllerFunctionsValue([])).toBeNull();
    expect(localControllerFunctionsValue(['Teleport'])).toBeNull();
    expect(localControllerFunctionsValue(['AuthorizationCache', 'Teleport'])).toBeNull();
    expect(localControllerFunctionsValue(['Proxy', 'AuthorizationCache'])).toBeNull();
  });

  it('reads a reported value, leaving unknown names out', () => {
    expect(parseLocalControllerFunctions('LocalAuthorizationList, Proxy,Teleport')).toEqual([
      'LocalAuthorizationList',
      'Proxy',
    ]);
    expect(parseLocalControllerFunctions(null)).toEqual([]);
  });
});
