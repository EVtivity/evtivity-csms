// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApexChart } from '../ui/apex-chart';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import zh from '../../i18n/locales/zh.json';
import zhTW from '../../i18n/locales/zh-TW.json';

const chart = vi.hoisted(() => ({
  created: vi.fn(),
  render: vi.fn(() => Promise.resolve()),
  updateOptions: vi.fn(() => Promise.resolve()),
  updateSeries: vi.fn(() => Promise.resolve()),
  destroy: vi.fn(),
}));

vi.mock('apexcharts', () => ({
  default: class {
    w = {
      config: { tooltip: { shared: true } },
      globals: {
        xyCharts: false,
        comboCharts: false,
        seriesXvalues: [],
        collapsedSeriesIndices: [],
        tooltip: { showOnIntersect: true },
      },
    };
    constructor(host: HTMLElement, options: unknown) {
      chart.created(host, options);
      // Three bars that open a tooltip for a mouse event, as the library's own do.
      host.innerHTML = `<div class="apexcharts-canvas"><svg class="apexcharts-svg"><g>
        <path class="apexcharts-bar-area" data-v="1"/><path class="apexcharts-bar-area" data-v="2"/>
        <path class="apexcharts-bar-area" data-v="3"/></g></svg>
        <div class="apexcharts-tooltip"><div class="apexcharts-tooltip-title">Mon</div>
        <div class="apexcharts-tooltip-series-group apexcharts-active"><div class="apexcharts-tooltip-y-group">
        <span>Energy: </span><span class="v"></span></div></div></div></div>`;
      for (const bar of host.querySelectorAll('path')) {
        bar.addEventListener('mousemove', () => {
          const value = host.querySelector('.v');
          if (value !== null) value.textContent = bar.getAttribute('data-v');
          host.querySelector('.apexcharts-tooltip')?.classList.add('apexcharts-active');
        });
      }
    }
    render = chart.render;
    updateOptions = chart.updateOptions;
    updateSeries = chart.updateSeries;
    destroy = chart.destroy;
  },
}));

const series = (value: number) => [{ name: 'Energy', data: [value] }];
const options = (color = 'red') => ({ chart: { id: 'c' }, colors: [color] });

describe('ApexChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('draws once, with type, size and series merged into the options', () => {
    const { getByRole } = render(
      <ApexChart label="Energy" type="bar" series={series(1)} options={options()} height={300} />,
    );
    expect(chart.created).toHaveBeenCalledExactlyOnceWith(getByRole('application'), {
      chart: { id: 'c', type: 'bar', height: 300, width: '100%' },
      colors: ['red'],
      // A clicked bar keeps its color.
      states: { active: { filter: { type: 'none' } } },
      series: series(1),
    });
    expect(chart.render).toHaveBeenCalledOnce();
  });

  it('changes nothing for equal values, moves new series, redraws for new options', () => {
    const { rerender, unmount } = render(
      <ApexChart label="Energy" type="bar" series={series(1)} options={options()} />,
    );
    rerender(<ApexChart label="Energy" type="bar" series={series(1)} options={options()} />);
    expect(chart.updateSeries).not.toHaveBeenCalled();
    expect(chart.updateOptions).not.toHaveBeenCalled();

    rerender(<ApexChart label="Energy" type="bar" series={series(2)} options={options()} />);
    expect(chart.updateSeries).toHaveBeenCalledExactlyOnceWith(series(2));
    expect(chart.updateOptions).not.toHaveBeenCalled();

    rerender(<ApexChart label="Energy" type="bar" series={series(3)} options={options('blue')} />);
    expect(chart.updateOptions).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ colors: ['blue'], series: series(3) }),
    );
    expect(chart.updateSeries).toHaveBeenCalledOnce();

    unmount();
    expect(chart.destroy).toHaveBeenCalledOnce();
    expect(chart.created).toHaveBeenCalledOnce();
  });

  it('a tap shows the tooltip of what it hits, a click on the legend none', () => {
    const { container } = render(
      <ApexChart label="Energy" type="donut" series={series(1)} options={options()} />,
    );
    const tooltip = container.querySelector('.apexcharts-tooltip') as HTMLElement;
    fireEvent.click(tooltip);
    expect(tooltip.classList.contains('apexcharts-active')).toBe(false);
    fireEvent.click(container.querySelector('path[data-v="2"]') as Element);
    expect(tooltip.classList.contains('apexcharts-active')).toBe(true);
    expect(tooltip.textContent).toContain('Energy: 2');
  });

  it('the chart knows the place of a slice before the slice opens its tooltip', () => {
    const { container, getByRole } = render(
      <ApexChart label="Energy" type="donut" series={series(1)} options={options()} />,
    );
    const slice = container.querySelector('path[data-v="1"]') as Element;
    vi.spyOn(slice, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 100, 40, 20));
    // As in the library: the chart keeps the place of an event that bubbles up to it, and the slice
    // reads that place when the event is still at the slice.
    let place: number[] = [];
    const opened: number[][] = [];
    const host = getByRole('application');
    host.addEventListener('mousemove', (e) => {
      place = [e.clientX, e.clientY];
    });
    slice.addEventListener('mousemove', () => opened.push(place));

    fireEvent.keyDown(host, { key: 'ArrowRight' });
    expect(opened).toEqual([[220, 110]]);
    place = [];
    fireEvent.click(slice, { clientX: 205, clientY: 112 });
    expect(opened).toEqual([
      [220, 110],
      [205, 112],
    ]);
  });

  it.each([
    ['left', -14, 40, '22px'],
    ['right', 300, 40, '-118px'],
    ['top', 100, -30, '0px 38px'],
    ['no', 100, 40, '0px'],
  ])(
    'moves a tooltip that ran past the %s edge back onto the screen',
    async (_, left, top, moved) => {
      const spies = [
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390),
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200),
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60),
      ];
      const { container } = render(
        <ApexChart label="Energy" type="bar" series={series(1)} options={options()} />,
      );
      const tooltip = container.querySelector('.apexcharts-tooltip') as HTMLElement;
      tooltip.classList.add('apexcharts-active');
      tooltip.style.left = `${String(left)}px`;
      tooltip.style.top = `${String(top)}px`;
      await vi.waitFor(() => {
        expect(tooltip.style.translate).toBe(moved);
      });
      expect(tooltip.style.maxWidth).toBe('374px');
      for (const spy of spies) spy.mockRestore();
    },
  );

  it('draws again after React mounts it twice (strict mode)', () => {
    render(
      <StrictMode>
        <ApexChart label="Energy" type="bar" series={series(1)} options={options()} />
      </StrictMode>,
    );
    expect(chart.created).toHaveBeenCalledTimes(2);
    expect(chart.destroy).toHaveBeenCalledOnce();
  });

  it('walks the values with the arrow keys, says each one, and leaves with Escape', () => {
    vi.useFakeTimers();
    try {
      const outside = vi.fn<(key: string) => void>();
      const { container } = render(
        <div
          onKeyDown={(event) => {
            outside(event.key);
          }}
        >
          <ApexChart label="Energy" type="bar" series={series(1)} options={options()} />
        </div>,
      );
      const area = screen.getByRole('application');
      expect(area.tabIndex).toBe(0);
      expect(area.className).toContain('focus-visible:ring-2');
      const spoken = container.querySelector('[aria-live]');
      const press = (key: string): void => {
        fireEvent.keyDown(area, { key });
        act(() => {
          vi.advanceTimersByTime(50);
        });
      };
      const tooltip = container.querySelector('.apexcharts-tooltip');
      press('ArrowRight');
      expect(spoken?.textContent).toBe('Mon, Energy: 1');
      press('ArrowDown');
      expect(spoken?.textContent).toBe('Mon, Energy: 2');
      press('End');
      press('ArrowRight');
      expect(spoken?.textContent).toBe('Mon, Energy: 3');
      press('ArrowLeft');
      expect(spoken?.textContent).toBe('Mon, Energy: 2');
      press('Home');
      expect(spoken?.textContent).toBe('Mon, Energy: 1');
      expect(tooltip?.classList.contains('apexcharts-active')).toBe(true);

      outside.mockClear();
      press('Escape');
      expect(tooltip?.classList.contains('apexcharts-active')).toBe(false);
      expect(spoken?.textContent).toBe('');
      expect(outside).not.toHaveBeenCalled();
      // With no tooltip open, Escape belongs to the page again.
      press('Escape');
      expect(outside).toHaveBeenCalledWith('Escape');

      press('ArrowRight');
      fireEvent.blur(area);
      expect(tooltip?.classList.contains('apexcharts-active')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['en', en],
    ['de', de],
    ['es', es],
    ['zh', zh],
    ['zh-TW', zhTW],
  ])('gives screen readers a name and a table in %s', async (language, texts) => {
    const i18n = i18next.createInstance();
    await i18n
      .use(initReactI18next)
      .init({ lng: language, resources: { [language]: { translation: texts } } });
    const data = Array.from({ length: 53 }, (_, i) => i + 0.5);
    render(
      <I18nextProvider i18n={i18n}>
        <ApexChart label="Energie" type="bar" series={[{ name: 'kWh', data }]} options={{}} />
      </I18nextProvider>,
    );
    expect(
      screen.getByRole('application', {
        name: `Energie${language.startsWith('zh') ? '。' : '. '}${texts.charts.keysHint}`,
      }),
    ).toBeDefined();
    const table = screen.getByRole('table', { name: 'Energie' });
    expect(table.querySelectorAll('tbody tr')).toHaveLength(50);
    expect(table.querySelector('thead')?.textContent).toBe(`${texts.charts.tableLabel}kWh`);
    expect(table.querySelector('td')?.textContent).toBe(
      ['de', 'es'].includes(language) ? '0,5' : '0.5',
    );
    expect(screen.getByText(texts.charts.tableMoreRows.replace('{{number}}', '3'))).toBeDefined();
  });
});
