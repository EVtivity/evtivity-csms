// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Every From and To pair of days renders through the shared `DateRangeControl`
 * (`components/DateRangeControl.tsx`), never two `DateInput` fields side by
 * side (every date range in the CSMS and the
 * portal uses the shared component). This guard scans both apps and fails on a
 * file outside the shared component that renders `DateInput` twice or more,
 * unless the file is listed in `ALLOWED` with a reason.
 *
 * The same holds for date-time windows: every start and end pair of
 * `DateTimeInput` fields renders through the shared `DateTimeRangeControl`
 * (`components/ui/date-time-range-control.tsx` in each app), so the end-after-start check is the
 * same everywhere. A file
 * outside it that renders `DateTimeInput` twice or more fails, unless listed in
 * `ALLOWED_DATE_TIME`.
 */

const CSMS_SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const PORTAL_SOURCES = import.meta.glob<string>(
  ['../../../../portal/src/**/*.tsx', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const SHARED = new Set(['csms/components/DateRangeControl.tsx']);

/**
 * Files with two `DateInput` fields that are not a From and To range, as
 * `<app>/<path>`, with the reason. Keep this list short.
 */
const ALLOWED: Record<string, string> = {
  'csms/components/fleet/DepartureDialog.tsx':
    'departure and arrival moments, each a day with its own time of day in the depot time zone',
};

const DATE_TIME_SHARED = new Set([
  'csms/components/ui/date-time-range-control.tsx',
  'portal/components/ui/date-time-range-control.tsx',
]);

/** Files with two `DateTimeInput` fields that are not a start and end window, with the reason. */
const ALLOWED_DATE_TIME: Record<string, string> = {
  'csms/components/StationCommands.tsx':
    'the Update Firmware retrieve time of the OCPP 2.x and the OCPP 1.6 command forms, each one moment',
};

function relative(path: string): string {
  const portal = path.indexOf('/portal/src/');
  if (portal !== -1) return `portal/${path.slice(portal + '/portal/src/'.length)}`;
  return `csms/${path.replace(/^(\.\.\/)+/, '')}`;
}

/** Files whose date fields save nothing, or whose form is in the file that renders them. */
const NO_SAVE: Record<string, string> = {
  'csms/components/DateRangeControl.tsx': 'the shared range of a report or list',
  'csms/components/layout/LayoutReplayBar.tsx': 'the day a layout shows',
  'csms/components/StationSecurity.tsx': 'the filter of the connection log',
  'csms/components/FirmwareDeliveryFields.tsx': 'fields of the firmware campaign forms',
  'csms/components/SchemaForm.tsx': 'fields of the command form in StationCommands',
};

/** Counts `<DateInput` elements, skipping comments. */
export function dateInputCount(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return (code.match(/<DateInput\b/g) ?? []).length;
}

/** Counts `<DateTimeInput` elements, skipping comments. */
export function dateTimeInputCount(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return (code.match(/<DateTimeInput\b/g) ?? []).length;
}

function dateTimeOffenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries({ ...CSMS_SOURCES, ...PORTAL_SOURCES })) {
    const file = relative(path);
    if (DATE_TIME_SHARED.has(file) || ALLOWED_DATE_TIME[file] != null) continue;
    if (dateTimeInputCount(source) >= 2) found.push(file);
  }
  return found.sort();
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries({ ...CSMS_SOURCES, ...PORTAL_SOURCES })) {
    const file = relative(path);
    if (SHARED.has(file) || ALLOWED[file] != null) continue;
    if (dateInputCount(source) >= 2) found.push(file);
  }
  return found.sort();
}

describe('date range guard', () => {
  it('scans both apps', () => {
    const files = Object.keys({ ...CSMS_SOURCES, ...PORTAL_SOURCES }).map(relative);
    expect(files).toContain('csms/components/DateRangeControl.tsx');
    expect(files.some((f) => f.startsWith('portal/'))).toBe(true);
  });

  it('renders every From and To pair of days through DateRangeControl', () => {
    expect(offenders()).toEqual([]);
  });

  it('links the two calendars of every range: DateRangeControl has no way to unlink them', () => {
    const all = { ...CSMS_SOURCES, ...PORTAL_SOURCES };
    const shared = Object.entries(all).find(([path]) => SHARED.has(relative(path)))?.[1] ?? '';
    expect(shared).toContain("fromMax: to !== '' ? to : maxDate");
    expect(shared).not.toMatch(/\blinked\b/);
    const unlinked = Object.entries(all)
      .filter(([, source]) => /<DateRangeControl\b[^>]*\blinked=/.test(source))
      .map(([path]) => relative(path));
    expect(unlinked).toEqual([]);
  });

  it('counts DateInput elements, not mentions in comments', () => {
    expect(dateInputCount('<DateInput a />\n<DateInput b />')).toBe(2);
    expect(dateInputCount('// <DateInput />\n/* <DateInput /> */\n<DateInput />')).toBe(1);
  });

  it('keeps each allowed file in use', () => {
    const all = { ...CSMS_SOURCES, ...PORTAL_SOURCES };
    for (const file of Object.keys(ALLOWED)) {
      const entry = Object.entries(all).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
      expect(dateInputCount(entry?.[1] ?? ''), `${file} no longer has two DateInput fields`).toBe(
        2,
      );
    }
  });

  it('renders every start and end pair of date-times through DateTimeRangeControl', () => {
    expect(dateTimeOffenders()).toEqual([]);
  });

  // A text that is no date stops the submit of its form, or the button that asks for it.
  it('keeps date fields in a form, or beside a button that asks stoppedByUnreadableDate', () => {
    const loose = Object.entries({ ...CSMS_SOURCES, ...PORTAL_SOURCES })
      .filter(([path, source]) => {
        const file = relative(path);
        return (
          !file.includes('/components/ui/') &&
          NO_SAVE[file] == null &&
          /<(DateInput|DateTimeInput|DateTimeRangeControl)\b/.test(source) &&
          !/<form\b|<DialogForm\b|\basForm\b/.test(source) &&
          !(source.includes('data-date-fields') && source.includes('stoppedByUnreadableDate('))
        );
      })
      .map(([path]) => relative(path));
    expect(loose).toEqual([]);
  });

  it('counts DateTimeInput elements, not DateInput or comments', () => {
    expect(dateTimeInputCount('<DateTimeInput a />\n<DateInput b />')).toBe(1);
    expect(dateTimeInputCount('// <DateTimeInput />\n<DateTimeInput />\n<DateTimeInput />')).toBe(
      2,
    );
  });

  it('keeps each allowed date-time file in use', () => {
    const all = { ...CSMS_SOURCES, ...PORTAL_SOURCES };
    for (const file of [...Object.keys(ALLOWED_DATE_TIME), ...DATE_TIME_SHARED]) {
      const entry = Object.entries(all).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
    }
    for (const file of Object.keys(ALLOWED_DATE_TIME)) {
      const entry = Object.entries(all).find(([path]) => relative(path) === file);
      expect(
        dateTimeInputCount(entry?.[1] ?? ''),
        `${file} no longer has two DateTimeInput fields`,
      ).toBe(2);
    }
  });
});
