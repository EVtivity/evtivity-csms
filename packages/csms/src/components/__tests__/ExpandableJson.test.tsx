// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { JsonDetailBlock, jsonPreview } from '../ExpandableJson';

afterEach(cleanup);

describe('JSON inside a string', () => {
  it('shows without escaping in the preview and the expanded block', () => {
    const value = { techInfo: '{"user": "admin", "origin": "web 192.0.2.4"}' };
    const shown = { techInfo: { user: 'admin', origin: 'web 192.0.2.4' } };
    expect(jsonPreview(value)).toBe(JSON.stringify(shown));
    render(<JsonDetailBlock id="d" value={value} />);
    expect(screen.getByTestId('json-detail').querySelector('code')?.textContent).toBe(
      JSON.stringify(shown, null, 2),
    );
    // The stored value is not changed.
    expect(typeof value.techInfo).toBe('string');
  });

  it('unwraps a list, and JSON deeper in the value', () => {
    expect(jsonPreview({ a: [{ techInfo: '[1,"{\\"b\\":2}"]' }] })).toBe(
      '{"a":[{"techInfo":[1,{"b":2}]}]}',
    );
  });

  it.each([
    ['plain text', 'Boot reason RemoteReset'],
    ['a number', '123'],
    ['a quoted word', '"admin"'],
    ['malformed JSON', '{"user": "admin"'],
    ['text in braces', '{lid} open'],
    ['a number JavaScript would round', '{"id":12345678901234567890}'],
    ['a very long text', `[${'1,'.repeat(5000)}1]`],
  ])('keeps %s as it is', (_name, techInfo) => {
    expect(jsonPreview({ techInfo })).toBe(JSON.stringify({ techInfo }));
  });

  it('survives the deepest nesting it accepts', () => {
    const techInfo = `${'['.repeat(2048)}${']'.repeat(2048)}`;
    expect(jsonPreview({ techInfo })).toBe(`{"techInfo":${techInfo}}`);
  });
});
