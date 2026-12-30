// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { HelpTip } from '@/components/ui/help-tip';

afterEach(cleanup);

describe('the accessible name of the help icon', () => {
  it('is the help text', () => {
    render(<HelpTip content="It expires, because the station can change." />);
    expect(
      screen.getByRole('img', { name: 'It expires, because the station can change.' }),
    ).toBeTruthy();
  });

  it('is the help text inside elements that lay it out', () => {
    render(
      <HelpTip
        content={
          <div className="max-w-64">
            <p>First line.</p>
            <p>Second line.</p>
          </div>
        }
      />,
    );
    expect(screen.getByRole('img', { name: 'First line. Second line.' })).toBeTruthy();
  });

  it('is the label when there is one', () => {
    render(<HelpTip content={<div>Long help</div>} label="About the limit" />);
    expect(screen.getByRole('img', { name: 'About the limit' })).toBeTruthy();
  });
});
