// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SearchCombobox } from '@/components/ui/search-combobox';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const submitted = vi.fn();
afterEach(() => {
  submitted.mockReset();
});

function Form(): React.JSX.Element {
  const [query, setQuery] = useState('');
  return (
    <form
      noValidate
      data-testid="form"
      onSubmit={(e) => {
        e.preventDefault();
        submitted();
      }}
    >
      <SearchCombobox
        aria-label="Station"
        query={query}
        onQueryChange={setQuery}
        items={['CS-0004']}
        getKey={(x) => x}
        renderItem={(x) => x}
        onSelect={() => {
          setQuery('');
        }}
      />
    </form>
  );
}

// A filter typed but not picked was left out, so a report covered every site.
it('refuses the form while typed text was not picked', () => {
  render(<Form />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CS-0004' } });
  fireEvent.submit(screen.getByTestId('form'));
  expect(submitted).not.toHaveBeenCalled();
  expect(screen.getByText('validation.pickFromList')).toBeTruthy();
  expect(screen.getByRole('combobox').getAttribute('aria-invalid')).toBe('true');

  fireEvent.click(screen.getByRole('option'));
  expect(screen.queryByText('validation.pickFromList')).toBeNull();
  fireEvent.submit(screen.getByTestId('form'));
  expect(submitted).toHaveBeenCalledTimes(1);
});
