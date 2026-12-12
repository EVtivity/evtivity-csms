// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { RuleTester } from 'eslint';
import { afterAll, describe, it } from 'vitest';
import { noRawDescriptionList } from './no-raw-description-list.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run('no-raw-description-list', noRawDescriptionList, {
  valid: [
    '<DescriptionList layout="grid"><DescriptionItem label="Name">A</DescriptionItem></DescriptionList>',
    '<div><span>Name</span></div>',
  ],
  invalid: [
    { code: '<dl className="grid" />', errors: [{ messageId: 'rawList' }] },
    {
      code: '<div><dt>Name</dt><dd>A</dd></div>',
      errors: [{ messageId: 'rawList' }, { messageId: 'rawList' }],
    },
  ],
});
