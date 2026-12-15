// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import type { ResolvedField } from '@/lib/ocpp-schema';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));
// The write buttons read the viewer's permissions: this viewer holds them all.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { SchemaForm } from '../SchemaForm';

const itemsField: ResolvedField = {
  name: 'items',
  kind: 'array',
  required: false,
  arrayItemFields: [
    { name: 'flag', kind: 'boolean', required: false },
    { name: 'label', kind: 'string', required: false },
  ],
};

function description(el: HTMLElement): string {
  return (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

describe('SchemaForm', () => {
  afterEach(() => {
    cleanup();
  });

  it('gives every array item control its own id, so a label toggles only its own item', () => {
    const onChange = vi.fn();
    render(
      <SchemaForm
        fields={[itemsField]}
        values={{ items: [{ flag: false }, { flag: false }] }}
        onChange={onChange}
      />,
    );
    const ids = Array.from(document.querySelectorAll('input')).map((el) => el.id);
    expect(ids.every((id) => id !== '')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);

    const flags = screen.getAllByRole('checkbox', { name: 'flag' });
    expect(flags).toHaveLength(2);
    const secondLabel = document.querySelector(`label[for="${(flags[1] as HTMLElement).id}"]`);
    expect(secondLabel).not.toBeNull();
    fireEvent.click(secondLabel as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({
      items: [{ flag: false }, { flag: true }],
    });
  });

  it('names each checkbox once and links its error', () => {
    render(
      <SchemaForm
        fields={[itemsField]}
        values={{ items: [{ flag: false }] }}
        onChange={vi.fn()}
        errors={{ 'items.0.flag': 'Required' }}
      />,
    );
    const checkbox = screen.getByRole('checkbox', { name: 'flag' });
    expect(checkbox.id).toBe('schema-field-items-0-flag');
    expect(description(checkbox)).toBe('Required');
  });

  it('labels and describes text inputs by path', () => {
    render(
      <SchemaForm
        fields={[{ name: 'name', kind: 'string', required: true, description: 'The name.' }]}
        values={{}}
        onChange={vi.fn()}
        errors={{ name: 'Too short' }}
      />,
    );
    const input = screen.getByRole('textbox', { name: /name/ });
    expect(input.id).toBe('schema-field-name');
    expect(description(input)).toBe('Too short The name.');
  });
});
