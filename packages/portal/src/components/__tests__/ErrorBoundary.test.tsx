// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../ErrorBoundary';

function ThrowingComponent(): React.JSX.Element {
  throw new Error('Test error');
}

function WorkingComponent(): React.JSX.Element {
  return <div>Working content</div>;
}

describe('ErrorBoundary', () => {
  it('renders children when no error', () => {
    render(
      <ErrorBoundary>
        <WorkingComponent />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Working content')).toBeDefined();
  });

  it('renders error fallback when child throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <ThrowingComponent />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeDefined();
    expect(screen.getByText('Test error')).toBeDefined();
    expect(screen.getByText('Return home')).toBeDefined();

    spy.mockRestore();
  });
});

afterEach(() => {
  cleanup();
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
