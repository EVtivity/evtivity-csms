// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BrowserRouter, Link, Route, Routes } from 'react-router';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { BackButton } from '../back-button';

/** Opens `path` by its address, as a new document does: the browser has other entries before it. */
function open(path: string): void {
  window.history.pushState(null, '', '/another-website');
  window.history.pushState(null, '', path);
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<p>dashboard</p>} />
        <Route path="/home" element={<Link to="/run">run</Link>} />
        <Route path="/list" element={<p>the list</p>} />
        <Route path="/run" element={<BackButton to="/list" />} />
        <Route path="/no-list" element={<BackButton />} />
        <Route path="/fleet" element={<BackButton to="/list" />} />
        <Route
          path="/fleet/add"
          element={
            <>
              <p>the form</p>
              <BackButton to="/fleet" />
            </>
          }
        />
      </Routes>
    </BrowserRouter>,
  );
}

const back = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'nav.back' }));
};

afterEach(cleanup);

describe('BackButton', () => {
  it('leads to the list of the page when the page was opened by its address', () => {
    open('/run');
    back();
    expect(screen.getByText('the list')).toBeTruthy();
  });

  it('leads to the page before when the person came from there', async () => {
    open('/home');
    fireEvent.click(screen.getByText('run'));
    back();
    expect(await screen.findByText('run')).toBeTruthy();
  });

  it('leads to the Dashboard without a page before and without a list', () => {
    open('/no-list');
    back();
    expect(screen.getByText('dashboard')).toBeTruthy();
  });

  it('never leads back into a form that was opened by its address', async () => {
    open('/fleet/add');
    back();
    expect(screen.queryByText('the form')).toBeNull();
    back();
    expect(await screen.findByText('the list')).toBeTruthy();
  });
});
