// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { requiredError, wholeNumberError, optionalEmailError } from '../field-checks';

const t = ((key: string) => key) as unknown as TFunction;

const sources = import.meta.glob<string>('../../**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});

it('says what a field needs', () => {
  expect(requiredError(t, '  ')).toBe('validation.required');
  expect(requiredError(t, 'x')).toBeUndefined();
  expect(wholeNumberError(t, '', 1, 10)).toBe('validation.required');
  expect(wholeNumberError(t, 0, 1, 10)).toBe('validation.wholeNumberRange');
  expect(wholeNumberError(t, '1.5', 1, 10)).toBe('validation.wholeNumberRange');
  expect(wholeNumberError(t, '10', 1, 10)).toBeUndefined();
});

// Without it the browser shows its own message, in the language of the browser.
it('turns the validation of the browser off in every form', () => {
  const forms = Object.entries(sources)
    .filter(([file]) => !file.endsWith('.test.tsx'))
    .flatMap(([file, text]) =>
      [...text.matchAll(/<form\b/g)].map((m) => {
        let depth = 0;
        let end = m.index;
        while (text[end] !== '>' || depth > 0 || text[end - 1] === '=') {
          if (text[end] === '{') depth++;
          if (text[end] === '}') depth--;
          end++;
        }
        return { file, tag: text.slice(m.index, end) };
      }),
    );
  expect(forms.length).toBeGreaterThan(50);
  expect(forms.filter(({ tag }) => !tag.includes('noValidate')).map(({ file }) => file)).toEqual(
    [],
  );
});

const SITE_FORMS = import.meta.glob<string>(
  ['../../pages/SiteCreate.tsx', '../../components/site/SiteDetailsTab.tsx'],
  { query: '?raw', import: 'default', eager: true },
);

describe('optionalEmailError', () => {
  const t = ((key: string) => key) as unknown as Parameters<typeof optionalEmailError>[0];

  it('takes an empty field and an address with spaces around it', () => {
    expect(optionalEmailError(t, '  ')).toBeUndefined();
    expect(optionalEmailError(t, ' dana@example.com ')).toBeUndefined();
  });

  it('names an address that is none', () => {
    expect(optionalEmailError(t, 'dana-at-example')).toBe('validation.email');
  });

  it('is what both site forms use, so they never show the English text of the API', () => {
    const sources = Object.values(SITE_FORMS);
    expect(sources).toHaveLength(2);
    for (const source of sources) {
      expect(source).toContain('optionalEmailError(t, contactEmail)');
      expect(source).toMatch(/error=\{hasSubmitted && \w+\.contactEmail\}/);
    }
  });

  it('is joined by the refusals of the server at every other field of both site forms', () => {
    const fields = 'name address city state postalCode country latitude longitude timezone';
    const more = 'hoursOfOperation contactName contactPhone';
    for (const source of Object.values(SITE_FORMS)) {
      expect(source).toContain('useFormErrors(');
      for (const field of `${fields} ${more}`.split(' ')) {
        expect(source).toContain(`error={hasSubmitted && errors.${field}}`);
      }
    }
  });
});
