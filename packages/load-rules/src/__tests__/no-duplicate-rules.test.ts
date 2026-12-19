// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One copy of the load management rules: no code outside @evtivity/load-rules
// defines a function or constant under a name the package exports, or holds a
// renamed or reformatted copy of one of its functions or files. Every caller
// imports the package instead.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  codeFiles,
  duplicateFindings,
  rulesInventory,
} from '../../../../scripts/lib/load-rules-duplicate-guard.mjs';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const RULES_SRC = path.join(ROOT, 'packages/load-rules/src');

/** `<file>#<name>`: a definition under a rules name that is not a copy, and why. */
const ALLOWED_NAMES: Record<string, string> = {
  // Test oracles keep their own values, so they can catch a wrong value in the rules.
  'packages/css/src/station-simulator.ts#AC_MIN_CURRENT_A':
    'the simulator plays the station: its own IEC 61851 6 A minimum, independent of the CSMS rules',
  'packages/api/src/__tests__/helpers/lm-property/harness-pause-checks.ts#PAUSE_HOLD_MS':
    'the property harness checks R3 with its own 15-minute hold, independent of the rules',
  'packages/api/src/__tests__/helpers/lm-property/harness-idle-checks.ts#EPSILON_KW':
    'the property harness checks R5 with its own slack, independent of the rules',
  'packages/css/src/station-simulator.ts#supportedRateUnits':
    'the simulated station reads its own SmartChargingCtrlr.RateUnit setting',
  'packages/ocpp/src/server/message-correlator.ts#clearPending':
    'rejects the OCPP calls still waiting for a reply when a connection closes',
  'packages/services/src/station-limit-check.service.ts#clearPending':
    'clears the test profiles of a station limit check run',
};

/**
 * Exceptions for repository files that are not published with the public
 * repo, kept beside those files and read only where they exist.
 */
function unpublishedAllowedNames(): Record<string, string> {
  const file = path.join(ROOT, 'internal-scripts', 'load-rules-allowed-names.json');
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}

const ALL_ALLOWED_NAMES: Record<string, string> = {
  ...ALLOWED_NAMES,
  ...unpublishedAllowedNames(),
};

/**
 * Every code file of the CSMS outside the rules package, in groups: one per
 * package (its src and e2e folders) and one per root folder. Each group is its
 * own test case with its own time limit, so the scan of every file never runs
 * as one long case on a busy CI runner.
 */
function csmsFileGroups(): Array<[string, string[]]> {
  const packages = readdirSync(path.join(ROOT, 'packages')).filter((pkg) => pkg !== 'load-rules');
  const groups: Array<[string, string[]]> = [
    ...packages.map((pkg): [string, string[]] => [
      `packages/${pkg}`,
      [
        ...codeFiles(path.join(ROOT, 'packages', pkg, 'src')),
        ...codeFiles(path.join(ROOT, 'packages', pkg, 'e2e')),
      ],
    ]),
    ['scripts', codeFiles(path.join(ROOT, 'scripts'))],
    ['internal-scripts', codeFiles(path.join(ROOT, 'internal-scripts'))],
    ['e2e', codeFiles(path.join(ROOT, 'e2e'))],
  ];
  return groups.filter(([, files]) => files.length > 0);
}

const fixtures: string[] = [];
function fixtureFile(name: string, text: string): { dir: string; file: string } {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'load-rules-dup-')));
  fixtures.push(dir);
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { dir, file };
}

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('load management rules exist once, in @evtivity/load-rules', () => {
  it('reads a non-empty inventory of the package', () => {
    const inventory = rulesInventory(RULES_SRC);
    expect(inventory.names.get('computeHierarchicalAllocation')).toBe('load-management-rules.ts');
    expect(inventory.names.get('mightEnforceKw')).toBe('load-limit-might.ts');
    expect(inventory.functions.size).toBeGreaterThan(150);
    expect(inventory.files.size).toBeGreaterThanOrEqual(24);
  });

  it('scans the packages and the root code folders', () => {
    const groups = csmsFileGroups().map(([name]) => name);
    expect(groups).toEqual(expect.arrayContaining(['packages/api', 'packages/ocpp', 'scripts']));
  });

  it.each(csmsFileGroups())(
    'finds no copy or redefinition in %s',
    { timeout: 120_000 },
    (_group, files) => {
      expect(
        duplicateFindings({
          rulesSrc: RULES_SRC,
          files,
          root: ROOT,
          allowedNames: ALL_ALLOWED_NAMES,
        }),
      ).toEqual([]);
    },
  );

  it('lists only exceptions the guard would report without them', () => {
    const keys = Object.keys(ALL_ALLOWED_NAMES);
    const exceptionFiles = [...new Set(keys.map((key) => key.split('#')[0] ?? ''))];
    // One guard run over every exception file: the rules inventory is built once.
    const found = duplicateFindings({
      rulesSrc: RULES_SRC,
      files: exceptionFiles.map((file) => path.join(ROOT, file)),
      root: ROOT,
    });
    for (const key of keys) {
      const [file = ''] = key.split('#');
      const name = key.slice(file.length + 1);
      expect(
        found.some((f) => f.startsWith(file) && f.includes(` ${name} `)),
        key,
      ).toBe(true);
    }
  });

  describe('the guard fails on each kind of copy', () => {
    const rules = readFileSync(path.join(RULES_SRC, 'load-management-rules.ts'), 'utf8');
    const start = rules.indexOf('export function computeHierarchicalAllocation(');
    const end = rules.indexOf('\n}\n', start) + 3;
    const original = rules.slice(start, end);

    it('a function redefined under a rules name', () => {
      const { dir, file } = fixtureFile(
        'a.ts',
        'export function mightEnforceKw(): number {\n  return 0;\n}\n',
      );
      expect(duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir })).toEqual([
        'a.ts:1 mightEnforceKw redefines load-limit-might.ts#mightEnforceKw',
      ]);
    });

    it('a constant redefined under a rules name', () => {
      const { dir, file } = fixtureFile('b.ts', 'export const LOAD_MANAGEMENT_STACK_LEVEL = 3;\n');
      expect(duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir })).toEqual([
        'b.ts LOAD_MANAGEMENT_STACK_LEVEL redefines load-management-profiles.ts#LOAD_MANAGEMENT_STACK_LEVEL',
      ]);
    });

    it('a copied function, renamed, with its locals renamed and reformatted', () => {
      let copy = original.replace('computeHierarchicalAllocation', 'shareSiteLoad');
      for (const local of ['strategy', 'root', 'node']) {
        copy = copy.replace(new RegExp(`\\b${local}\\b`, 'g'), `${local}Renamed`);
      }
      copy = copy.replace(/\n\s*\/\/[^\n]*/g, '').replace(/\n {2}/g, '\n      ');
      const { dir, file } = fixtureFile('c.tsx', copy);
      const findings = duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir });
      expect(findings).toContain(
        'c.tsx:1 shareSiteLoad copies load-management-rules.ts#computeHierarchicalAllocation',
      );
      // Its inner helpers are copies too.
      expect(findings).toContain(
        'c.tsx:17 phaseMultipliers copies load-management-rules.ts#phaseMultipliers',
      );
    });

    it('a copy with one number changed, as a variant', () => {
      const a = rules.indexOf('export function computeEqualShareAllocation(');
      const fn = rules.slice(a, rules.indexOf('\n}\n', a) + 3);
      const changed = fn
        .replace('computeEqualShareAllocation', 'shareLoad')
        .replace('active.length === 0', 'active.length === 1');
      expect(changed).not.toBe(fn.replace('computeEqualShareAllocation', 'shareLoad'));
      const { dir, file } = fixtureFile('v.ts', changed);
      expect(duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir })).toContain(
        'v.ts:1 shareLoad is a variant of (other literals) load-management-rules.ts#computeEqualShareAllocation',
      );
    });

    it('a renamed copy of a short function', () => {
      const supply = readFileSync(path.join(RULES_SRC, 'energy-supply.ts'), 'utf8');
      const a = supply.indexOf('export function lowestRating(');
      const fn = supply
        .slice(a, supply.indexOf('\n}\n', a) + 3)
        .replace('lowestRating', 'smallest');
      const { dir, file } = fixtureFile('s.ts', fn);
      expect(duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir })).toEqual([
        's.ts:1 smallest copies energy-supply.ts#lowestRating',
      ]);
    });

    it('a class redefined under a rules name', () => {
      const { dir, file } = fixtureFile(
        'k.ts',
        'export class RaiseBasisChanged extends Error {}\n',
      );
      expect(duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir })).toEqual([
        'k.ts RaiseBasisChanged redefines load-limit-sends.ts#RaiseBasisChanged',
      ]);
    });

    it('a copied file', () => {
      const text = readFileSync(path.join(RULES_SRC, 'load-limit-credit.ts'), 'utf8');
      const { dir, file } = fixtureFile('d.ts', text.replace(/\/\/[^\n]*\n/g, ''));
      const findings = duplicateFindings({ rulesSrc: RULES_SRC, files: [file], root: dir });
      expect(findings[0]).toBe('d.ts:1 copy of the file load-limit-credit.ts');
    });
  });
});
