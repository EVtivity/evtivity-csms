// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../ErrorBoundary';
import app from '../../App.tsx?raw';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Broken(): React.JSX.Element {
  throw new Error('broken page');
}

it('shows our error page for a page that fails, not the one of the router', () => {
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <ErrorBoundary>
          <Broken />
        </ErrorBoundary>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  expect(screen.getByTestId('error-page')).toBeTruthy();
  expect(screen.getByText('broken page')).toBeTruthy();
  expect(screen.queryByText(/Unexpected Application Error/)).toBeNull();
});

it('is built like that in the app', () => {
  expect(app).toMatch(/createBrowserRouter\(\[[^;]*<ErrorBoundary>\s*<AppRoutes \/>/);
});

it('says that a page could not be loaded and offers to load it again', () => {
  function NotLoaded(): React.JSX.Element {
    throw new TypeError('Failed to fetch dynamically imported module: https://x/assets/Sites-1.js');
  }
  render(
    <ErrorBoundary>
      <NotLoaded />
    </ErrorBoundary>,
  );
  expect(screen.getByRole('heading').textContent).toMatch(/could not be loaded/i);
  expect(screen.getByRole('button', { name: /load again/i })).toBeTruthy();
  // The technical text and the way home help nobody here.
  expect(screen.queryByText(/dynamically imported/)).toBeNull();
  expect(screen.getAllByRole('button')).toHaveLength(1);
});
