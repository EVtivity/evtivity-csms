// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { RecordPage } from '../RecordPage';

afterEach(cleanup);

function Page(): React.JSX.Element {
  const [text, setText] = useState('stored');
  return (
    <>
      <input
        aria-label="name"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <Link to="/sites/one?tab=ai">tab</Link>
      <Link to="/sites/two">next</Link>
    </>
  );
}

it('keeps a page while its record stays, and starts again with the next record', () => {
  render(
    <MemoryRouter initialEntries={['/sites/one']}>
      <Routes>
        <Route
          path="/sites/:id"
          element={
            <RecordPage>
              <Page />
            </RecordPage>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  const field = (): HTMLInputElement => screen.getByLabelText('name');
  fireEvent.change(field(), { target: { value: 'typed for one' } });
  fireEvent.click(screen.getByText('tab'));
  expect(field().value).toBe('typed for one');
  fireEvent.click(screen.getByText('next'));
  expect(field().value).toBe('stored');
});
