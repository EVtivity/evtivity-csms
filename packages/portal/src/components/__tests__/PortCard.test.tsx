// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { id?: number }) =>
      opts?.id != null ? `${key}:${String(opts.id)}` : key,
  }),
}));

import { PortCard } from '../PortCard';

afterEach(cleanup);

function lines(): HTMLElement[] {
  return screen.getAllByTestId('port-card-connector');
}

describe('PortCard', () => {
  it('shows one connector line with its face, power and current', () => {
    render(
      <PortCard
        evseId={1}
        status="available"
        available
        connectors={[
          { connectorId: 1, connectorType: 'Type2', maxPowerKw: '22.00', maxCurrentAmps: 32 },
        ]}
      />,
    );
    const [line] = lines();
    expect(lines()).toHaveLength(1);
    expect(within(line as HTMLElement).getByText('Type 2')).toBeTruthy();
    expect(within(line as HTMLElement).getByText('22 kW / 32 A')).toBeTruthy();
    expect(
      within(line as HTMLElement)
        .getByTestId('connector-face-icon')
        .getAttribute('data-connector'),
    ).toBe('type2');
    expect(screen.getByText('stationDetail.connectorPort:1')).toBeTruthy();
    expect(screen.getAllByText('status.available')).toHaveLength(1);
  });

  it('shows one line per connector of two types, in connector id order, with their own power', () => {
    render(
      <PortCard
        evseId={2}
        status="charging"
        available
        connectors={[
          { connectorId: 2, connectorType: 'CHAdeMO', maxPowerKw: 50 },
          { connectorId: 1, connectorType: 'CCS1', maxPowerKw: 150, maxCurrentAmps: 200 },
        ]}
      />,
    );
    const [first, second] = lines();
    expect(within(first as HTMLElement).getByText('CCS1')).toBeTruthy();
    expect(within(first as HTMLElement).getByText('150 kW / 200 A')).toBeTruthy();
    expect(within(second as HTMLElement).getByText('CHAdeMO')).toBeTruthy();
    expect(within(second as HTMLElement).getByText('50 kW')).toBeTruthy();
    expect(
      screen.getAllByTestId('connector-face-icon').map((i) => i.getAttribute('data-connector')),
    ).toEqual(['ccs1', 'chademo']);
    expect(screen.queryByText('CCS1, CHAdeMO')).toBeNull();
    // One EVSE status for the card.
    expect(screen.getAllByText('status.charging')).toHaveLength(1);
  });

  it('gives two connectors of the same type a line each', () => {
    render(
      <PortCard
        evseId={1}
        status="available"
        available
        connectors={[
          { connectorId: 1, connectorType: 'Type1', maxPowerKw: 7.2 },
          { connectorId: 2, connectorType: 'Type1', maxPowerKw: 11 },
        ]}
      />,
    );
    expect(lines()).toHaveLength(2);
    expect(screen.getAllByText('J1772')).toHaveLength(2);
    expect(screen.getByText('7.2 kW')).toBeTruthy();
    expect(screen.getByText('11 kW')).toBeTruthy();
  });

  it('draws a neutral face for an unknown connector type', () => {
    render(
      <PortCard
        evseId={1}
        status="available"
        available
        connectors={[
          { connectorId: 1, connectorType: 'VendorPlug', maxPowerKw: null },
          { connectorId: 2, connectorType: null, maxPowerKw: null },
        ]}
      />,
    );
    expect(
      screen.getAllByTestId('connector-face-icon').map((i) => i.getAttribute('data-connector')),
    ).toEqual(['neutral', 'neutral']);
    expect(screen.getByText('VendorPlug')).toBeTruthy();
    expect(screen.getByText('connectorTypeNames.other')).toBeTruthy();
  });

  it('is a keyboard button when selectable: Enter and Space select, pressed state announced', () => {
    const onSelect = vi.fn();
    render(
      <PortCard
        evseId={2}
        status="available"
        available
        onSelect={onSelect}
        connectors={[{ connectorId: 1, connectorType: 'CCS1', maxPowerKw: 50 }]}
      />,
    );
    const button = screen.getByRole('button', { pressed: false });
    expect(button.getAttribute('tabindex')).toBe('0');
    expect(button.getAttribute('aria-label')).toBe(
      'stationDetail.connectorPort:2, status.available, CCS1',
    );
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: ' ' });
    fireEvent.keyDown(button, { key: 'a' });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('announces the selected card as pressed', () => {
    render(
      <PortCard
        evseId={1}
        status="available"
        available
        selected
        onSelect={() => undefined}
        connectors={[{ connectorId: 1, connectorType: 'Type2', maxPowerKw: 22 }]}
      />,
    );
    expect(screen.getByRole('button', { pressed: true })).toBeTruthy();
  });

  it('does not select an unavailable card from the keyboard or a click', () => {
    const onSelect = vi.fn();
    render(
      <PortCard
        evseId={1}
        status="faulted"
        available={false}
        onSelect={onSelect}
        connectors={[{ connectorId: 1, connectorType: 'Type2', maxPowerKw: 22 }]}
      />,
    );
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.click(button);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is no button when the card only shows the port', () => {
    render(
      <PortCard
        evseId={1}
        status="available"
        available
        connectors={[{ connectorId: 1, connectorType: 'Type2', maxPowerKw: 22 }]}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});
