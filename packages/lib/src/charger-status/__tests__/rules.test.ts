// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { connectorSummaryStatus, evseDisplayStatus } from '../index.js';

describe('evseDisplayStatus', () => {
  it('is the connector status of a 1-connector EVSE', () => {
    for (const s of ['available', 'charging', 'faulted', 'unavailable', 'reserved', 'finishing']) {
      expect(evseDisplayStatus([s])).toBe(s);
    }
  });

  it('shows a connector in use over an available one on a 2-connector EVSE', () => {
    expect(evseDisplayStatus(['available', 'charging'])).toBe('charging');
    expect(evseDisplayStatus(['occupied', 'available'])).toBe('occupied');
    expect(evseDisplayStatus(['suspended_ev', 'faulted'])).toBe('suspended_ev');
  });

  it('shows faulted or unavailable only when no connector can serve', () => {
    expect(evseDisplayStatus(['available', 'faulted'])).toBe('available');
    expect(evseDisplayStatus(['faulted', 'unavailable'])).toBe('faulted');
    expect(evseDisplayStatus(['unavailable', 'unavailable'])).toBe('unavailable');
    expect(evseDisplayStatus([])).toBe('unavailable');
  });

  it('shows a reservation over available', () => {
    expect(evseDisplayStatus(['available', 'reserved'])).toBe('reserved');
  });
});

describe('connectorSummaryStatus', () => {
  it('shows charging only while a connector charges or a session runs', () => {
    expect(connectorSummaryStatus(['available', 'charging'], false)).toBe('charging');
    expect(connectorSummaryStatus(['discharging'], false)).toBe('charging');
    expect(connectorSummaryStatus(['ev_connected'], true)).toBe('charging');
    expect(connectorSummaryStatus(['suspended_ev'], true)).toBe('charging');
    expect(connectorSummaryStatus(['suspended_ev'])).toBe('charging');
  });

  it.each(['occupied', 'preparing', 'ev_connected', 'finishing', 'suspended_ev', 'idle'])(
    'shows a car that is only plugged in as EV connected (%s)',
    (status) => {
      expect(connectorSummaryStatus(['available', status], false)).toBe('ev_connected');
    },
  );

  it('never lets a session whose end never came hide a free or faulted connector', () => {
    expect(connectorSummaryStatus(['faulted'], true)).toBe('faulted');
    expect(connectorSummaryStatus(['available', 'faulted'], true)).toBe('faulted');
    expect(connectorSummaryStatus(['available'], true)).toBe('available');
    expect(connectorSummaryStatus(['reserved'], true)).toBe('reserved');
  });

  it('keeps the order of the other states', () => {
    expect(connectorSummaryStatus(['reserved', 'faulted'])).toBe('reserved');
    expect(connectorSummaryStatus(['available', 'faulted'])).toBe('faulted');
    expect(connectorSummaryStatus([])).toBe('unknown');
    expect(connectorSummaryStatus(['available', 'available'])).toBe('available');
    // One of two is out of service: a car can still charge at the other.
    expect(connectorSummaryStatus(['available', 'unavailable'])).toBe('available');
    expect(connectorSummaryStatus(['unavailable', 'unavailable'])).toBe('unavailable');
  });
});
