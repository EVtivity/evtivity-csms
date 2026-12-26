// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Star } from 'lucide-react';
import { ColorSwatch } from '@/components/ui/color-swatch';
import { FileInput } from '@/components/ui/file-input';
import { PressArea } from '@/components/ui/press-area';
import { RoundIconButton } from '@/components/ui/round-icon-button';

describe('press components', () => {
  it('PressArea never submits a form and shows the focus ring', () => {
    render(<PressArea className="w-full">Row</PressArea>);
    const button = screen.getByRole('button', { name: 'Row' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toContain('focus-visible:ring-2');
    expect(button.className).toContain('w-full');
  });

  it('RoundIconButton is named, clickable and fills a highlighted icon', () => {
    const onClick = vi.fn();
    render(
      <>
        <RoundIconButton icon={Star} title="Favorites" highlighted badge="3" onClick={onClick} />
        <RoundIconButton icon={Star} title="Close" tone="overlay" onClick={onClick} />
      </>,
    );
    const favorites = screen.getByRole('button', { name: 'Favorites' });
    expect(favorites.className).toContain('text-warning-text');
    expect(favorites.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
    expect(favorites.textContent).toBe('3');
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.className).toContain('bg-black/50');
    expect(close.className).not.toContain('bg-muted');
    expect(close.querySelector('svg')?.getAttribute('fill')).toBe('none');
    fireEvent.click(close);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('ColorSwatch is a radio that reports its choice', () => {
    const onSelect = vi.fn();
    render(<ColorSwatch color="ff0000" selected onSelect={onSelect} />);
    const swatch = screen.getByRole('radio', { name: '#ff0000' });
    expect(swatch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(swatch);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('FileInput hands over the file, ignores an empty choice and gives its ref', () => {
    const onFile = vi.fn();
    const ref = createRef<HTMLInputElement>();
    render(<FileInput ref={ref} accept="image/*" testId="file" onFile={onFile} />);
    const input = screen.getByTestId('file');
    expect(ref.current).toBe(input);
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onFile).toHaveBeenCalledWith(file);
    fireEvent.change(input, { target: { files: [] } });
    expect(onFile).toHaveBeenCalledTimes(1);
  });
});
