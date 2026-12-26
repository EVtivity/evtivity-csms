// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { axisLabelRoom, timeLabelAnchor } from '@/lib/chart-labels';
import { useTranslation } from 'react-i18next';
import { formatClockTime, formatNumber } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';

interface PowerDataPoint {
  timestamp: string;
  powerW: number;
}

interface PowerChartProps {
  data: PowerDataPoint[];
  height?: number;
}

export function PowerChart({ data, height = 160 }: PowerChartProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useDriverTimezone();
  if (data.length < 2) {
    return (
      <div
        className="flex items-center justify-center text-sm text-muted-foreground"
        style={{ height }}
      >
        {t('sessionDetail.collectingData')}
      </div>
    );
  }

  const maxPower = Math.max(...data.map((d) => d.powerW), 1);
  const roundedMax = Math.ceil(maxPower / 1000) * 1000;
  const yTicks = [0, roundedMax / 2, roundedMax];

  const paddingLeft = axisLabelRoom(yTicks.map((tick) => formatPower(tick)));
  const paddingRight = 8;
  const paddingTop = 8;
  const paddingBottom = 24;
  const width = 400;

  const chartWidth = width - paddingLeft - paddingRight;
  const chartHeight = height - paddingTop - paddingBottom;

  const times = data.map((d) => new Date(d.timestamp).getTime());
  const minTime = Math.min(...times);
  const maxTime = Math.max(...times);
  const timeRange = maxTime - minTime || 1;

  function xPos(timestamp: string): number {
    const t = new Date(timestamp).getTime();
    return paddingLeft + ((t - minTime) / timeRange) * chartWidth;
  }

  function yPos(power: number): number {
    return paddingTop + chartHeight - (power / roundedMax) * chartHeight;
  }

  const linePath = data
    .map((d, i) => `${i === 0 ? 'M' : 'L'}${String(xPos(d.timestamp))},${String(yPos(d.powerW))}`)
    .join(' ');

  const firstTimestamp = data[0]?.timestamp ?? '';
  const lastTimestamp = data[data.length - 1]?.timestamp ?? '';
  const areaPath = `${linePath} L${String(xPos(lastTimestamp))},${String(paddingTop + chartHeight)} L${String(xPos(firstTimestamp))},${String(paddingTop + chartHeight)} Z`;

  const totalMinutes = (maxTime - minTime) / 60000;
  const tickCount = totalMinutes > 30 ? 4 : totalMinutes > 10 ? 3 : 2;
  const xTicks: number[] = [];
  for (let i = 0; i < tickCount; i++) {
    xTicks.push(minTime + (timeRange / (tickCount - 1)) * i);
  }

  function formatTime(ms: number): string {
    return formatClockTime(ms, timezone);
  }

  function formatPower(w: number): string {
    if (w >= 1000) return `${formatNumber(w / 1000, 0)}kW`;
    return `${formatNumber(w, 0)}W`;
  }

  return (
    <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="w-full" style={{ height }}>
      {yTicks.map((tick) => (
        <g key={tick}>
          <line
            x1={paddingLeft}
            y1={yPos(tick)}
            x2={width - paddingRight}
            y2={yPos(tick)}
            stroke="hsl(var(--border))"
            strokeWidth="1"
            strokeDasharray="4 2"
          />
          <text
            x={paddingLeft - 4}
            y={yPos(tick) + 4}
            textAnchor="end"
            className="fill-muted-foreground"
            fontSize="10"
          >
            {formatPower(tick)}
          </text>
        </g>
      ))}
      {xTicks.map((tick, i) => (
        <text
          key={tick}
          x={paddingLeft + ((tick - minTime) / timeRange) * chartWidth}
          y={height - 4}
          textAnchor={timeLabelAnchor(i, xTicks.length)}
          className="fill-muted-foreground"
          fontSize="10"
        >
          {formatTime(tick)}
        </text>
      ))}
      <path d={areaPath} fill="hsl(var(--primary))" opacity="0.1" />
      <path
        d={linePath}
        fill="none"
        stroke="hsl(var(--primary))"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {data.length > 0 && (
        <circle
          cx={xPos(lastTimestamp)}
          cy={yPos(data[data.length - 1]?.powerW ?? 0)}
          r="4"
          fill="hsl(var(--primary))"
        />
      )}
    </svg>
  );
}
