// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { CancelButton } from '../cancel-button';
import { StopButton } from '../stop-button';
import { UploadButton } from '../upload-button';
import { UseVehicleButton } from '../use-vehicle-button';
import { RemoveButton } from '../remove-button';
import { MakeDefaultButton } from '../make-default-button';

afterEach(() => {
  cleanup();
});

describe('portal labeled buttons', () => {
  it('each draws its icon and label, never submits a form and calls onClick', () => {
    const onClick = vi.fn();
    render(
      <form>
        <CancelButton onClick={onClick} />
        <StopButton label="Stop Charging" onClick={onClick} />
        <UploadButton label="Choose Image" onClick={onClick} />
        <UseVehicleButton label="Use This Vehicle" onClick={onClick} />
        <RemoveButton label="Remove" onClick={onClick} />
        <MakeDefaultButton label="Set as Default" onClick={onClick} />
      </form>,
    );
    const names = [
      'common.cancel',
      'Stop Charging',
      'Choose Image',
      'Use This Vehicle',
      'Remove',
      'Set as Default',
    ];
    for (const name of names) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('type')).toBe('button');
      expect(button.querySelector('svg')).not.toBeNull();
      fireEvent.click(button);
    }
    expect(onClick).toHaveBeenCalledTimes(names.length);
  });

  it('gives the Stop Charging call to action its large full-width destructive form and pending ring', () => {
    render(<StopButton label="Stop Charging" size="lg" fullWidth pending onClick={() => {}} />);
    const button = screen.getByRole('button', { name: 'Stop Charging' });
    expect(button.className).toContain('w-full');
    expect(button.className).toContain('h-11');
    expect(button.className).toContain('bg-destructive');
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
  });

  it('draws the outline Remove with a red icon and the default one destructive', () => {
    render(
      <>
        <RemoveButton label="Outline" variant="outline" onClick={() => {}} />
        <RemoveButton label="Delete Account" onClick={() => {}} aria-describedby="why" />
      </>,
    );
    const outline = screen.getByRole('button', { name: 'Outline' });
    expect(outline.className).toContain('border-control');
    expect(outline.className).toContain('h-10');
    expect(outline.querySelector('svg')?.getAttribute('class')).toContain('text-destructive');
    const destructive = screen.getByRole('button', { name: 'Delete Account' });
    expect(destructive.className).toContain('bg-destructive');
    expect(destructive.getAttribute('aria-describedby')).toBe('why');
  });

  it('shows the pending ring on Upload and the label override on Cancel', () => {
    render(
      <>
        <UploadButton label="Choose Image" variant="default" pending onClick={() => {}} />
        <CancelButton label="Keep" onClick={() => {}} disabled />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Choose Image' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(screen.getByTestId('button-pending-spinner')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep' }).hasAttribute('disabled')).toBe(true);
  });
});
