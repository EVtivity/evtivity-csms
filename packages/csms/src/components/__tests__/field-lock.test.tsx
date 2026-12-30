// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { Checkbox } from '../ui/checkbox';
import { FieldLock } from '../ui/field-lock';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { Radio } from '../ui/radio';
import { Select } from '../ui/select';
import { Textarea } from '../ui/textarea';
import { Toggle } from '../ui/toggle';
import { ListFilterBar } from '../FilterBar';
import { SearchInput } from '../search-input';
import { WysiwygEditor } from '../wysiwyg-editor';

const noop = (): void => undefined;

function Fields(): React.JSX.Element {
  return (
    <>
      <Input aria-label="input" defaultValue="stored" />
      <Textarea aria-label="textarea" />
      <Select aria-label="select" />
      <Checkbox aria-label="checkbox" />
      <Radio aria-label="radio" />
      <PasswordInput aria-label="password" />
      <Toggle aria-label="toggle" checked={false} onCheckedChange={noop} />
    </>
  );
}

const NAMES = ['input', 'textarea', 'select', 'checkbox', 'radio', 'password', 'toggle'];

function disabled(name: string): boolean {
  return screen.getByLabelText<HTMLInputElement>(name).disabled;
}

afterEach(cleanup);

describe('FieldLock', () => {
  it('turns off every shared field inside it and keeps the value on screen', () => {
    render(
      <FieldLock locked>
        <Fields />
      </FieldLock>,
    );
    expect(NAMES.filter((name) => !disabled(name))).toEqual([]);
    expect(screen.getByDisplayValue('stored')).toBeTruthy();
  });

  it('changes nothing while it is open or absent', () => {
    render(
      <FieldLock locked={false}>
        <Fields />
        <Input aria-label="own" disabled />
      </FieldLock>,
    );
    expect(NAMES.filter(disabled)).toEqual([]);
    expect(disabled('own')).toBe(true);
    cleanup();
    render(<Fields />);
    expect(NAMES.filter(disabled)).toEqual([]);
  });

  it('follows the nearest one', () => {
    render(
      <FieldLock locked>
        <FieldLock locked={false}>
          <Input aria-label="own permission" />
        </FieldLock>
        <Input aria-label="outer" />
      </FieldLock>,
    );
    expect(disabled('own permission')).toBe(false);
    expect(disabled('outer')).toBe(true);
  });

  it('keeps copy fields, the search field and list filters usable', () => {
    render(
      <FieldLock locked>
        <Input aria-label="copy" readOnly defaultValue="https://example.com" />
        <SearchInput value="" onDebouncedChange={noop} ariaLabel="search" />
        <ListFilterBar filters={<Select aria-label="filter" />} activeCount={0} />
      </FieldLock>,
    );
    expect(disabled('copy')).toBe(false);
    expect(disabled('search')).toBe(false);
    expect(disabled('filter')).toBe(false);
  });

  it('shows the text of the editor without letting it change, and keeps the HTML source', () => {
    const { container } = render(
      <FieldLock locked>
        <WysiwygEditor value="<p>Hi</p>" onChange={noop} />
      </FieldLock>,
    );
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
    const enabled = [...container.querySelectorAll<HTMLButtonElement>('button[title]')]
      .filter((button) => !button.disabled)
      .map((button) => button.title);
    expect(enabled).toEqual(['editor.htmlSource']);
  });
});
