// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RemovableChip } from '../ui/removable-chip';
import { VariableChip } from '../ui/variable-chip';
import { ExpandedTableRow, Table, TableBody } from '../ui/table';

afterEach(() => {
  cleanup();
});

describe('RemovableChip', () => {
  it('shows its content and removes it with a named button', () => {
    const onRemove = vi.fn();
    render(
      <RemovableChip removeLabel="Remove tag Front" onRemove={onRemove}>
        Front
      </RemovableChip>,
    );
    expect(screen.getByText('Front')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Front' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe('VariableChip', () => {
  it('inserts its variable and explains it in a tooltip on focus', async () => {
    const onInsert = vi.fn();
    render(<VariableChip name="stationId" description="The station OCPP id" onInsert={onInsert} />);
    const chip = screen.getByRole('button', { name: '{{stationId}}' });
    expect(chip.getAttribute('title')).toBeNull();
    fireEvent.click(chip);
    expect(onInsert).toHaveBeenCalledWith('stationId');
    fireEvent.focus(chip);
    expect(await screen.findByText('The station OCPP id')).toBeTruthy();
  });

  it('carries its variable text when dragged', () => {
    render(<VariableChip name="driverName" onInsert={vi.fn()} draggable />);
    const setData = vi.fn();
    fireEvent.dragStart(screen.getByRole('button', { name: '{{driverName}}' }), {
      dataTransfer: { setData, effectAllowed: '' },
    });
    expect(setData).toHaveBeenCalledWith('text/plain', '{{driverName}}');
  });
});

describe('ExpandedTableRow', () => {
  it('spans every column with one muted cell', () => {
    render(
      <Table>
        <TableBody>
          <ExpandedTableRow colSpan={4}>
            <p>detail</p>
          </ExpandedTableRow>
        </TableBody>
      </Table>,
    );
    const cell = screen.getByText('detail').closest('td');
    expect(cell?.getAttribute('colspan')).toBe('4');
    expect(cell?.parentElement?.className).toContain('bg-muted/30');
  });
});
