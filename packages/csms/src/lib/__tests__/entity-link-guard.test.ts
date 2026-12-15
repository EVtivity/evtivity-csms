// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import routeAccessSource from '../../navigation/route-access.ts?raw';

/**
 * A link to a CSMS page renders as a link only when the viewer may open the
 * page (owner report 2026-12-12: the Finance Manager saw station links that
 * ended on "Station not found"). Every link to a page of `ROUTE_ACCESS` goes
 * through `EntityLink` (`components/entity-link.tsx`), which checks the same
 * rules as the page guard. This scans every CSMS source file and fails on a
 * `Link` or `CardListLink` whose `to` is a page of the map, and on one whose
 * `to` is computed (a variable or a call), unless `ALLOWED` names it with a
 * reason.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const OWNERS = new Set(['components/entity-link.tsx', 'components/ui/prev-next-buttons.tsx']);

/** `<file> <to text>` of a computed target that is not a page of the map, with the reason. */
const ALLOWED: Record<string, string> = {
  'components/AuthBranding.tsx linkTo': 'the sign-in branding link to the sign-in page',
  'components/settings/DataRetentionSettings.tsx DATA_RETENTION_TAB_PATH':
    'a Settings tab, guarded by the Settings page',
  'components/charts/OutstandingByAgeChart.tsx viewAllTo':
    'the View All link to the invoice list, shown on the finance Dashboard to invoice readers',
  'components/ui/stat-tile.tsx linkTo':
    'the whole-tile link of a stat to its list (the finance Dashboard tiles); the caller picks the list',
  'components/dashboard/FinanceOverdueInvoicesCard.tsx viewAllTo':
    'the View All link to the invoice list on the finance Dashboard',
  'components/dashboard/FinancePaymentsToAssignCard.tsx viewAllTo':
    'the View All link to the payment list on the finance Dashboard',
  'components/dashboard/FleetInvoicesWidget.tsx to':
    'a CardListLink row rendered only after useCanOpenPath admits its invoice',
  'components/ai/alerts/AiAlertsBanner.tsx PROVIDERS_LINK': 'a Settings > AI tab',
  'components/ai/alerts/AiAlertsBanner.tsx USAGE_LINK': 'a Settings > AI tab',
  'components/ai/insights/AiInsightsScopeNote.tsx AI_INSIGHTS_SETTINGS_PATH': 'a Settings > AI tab',
};

/**
 * Files still under a parallel change: their entity links move to `EntityLink`
 * when that change lands. Keep this list empty otherwise.
 */
const PENDING: Record<string, string> = {};

/** The page prefixes of `ROUTE_ACCESS`, read from its source (the module loads the auth store). */
const PAGE_PREFIXES = [...routeAccessSource.matchAll(/prefix: '([^']+)'/g)].map((m) => m[1] ?? '');

/** A literal target of a page of the map (`/stations/...`), not a create page (`/new`, `/add`). */
function isMappedPageLiteral(text: string): boolean {
  const path = text.replace(/^[`'"]/, '').replace(/[?#].*$/s, '');
  if (/\/(new|add)[`'"]?$/.test(path)) return false;
  return PAGE_PREFIXES.some((p) => path.startsWith(`${p}/`));
}

function isLiteral(expr: ts.Expression): boolean {
  return (
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isTemplateExpression(expr)
  );
}

export function findRawEntityLinks(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const open = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
    if (open != null) {
      const tag = open.tagName.getText(sf);
      if (tag === 'Link' || tag === 'CardListLink') {
        const to = open.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'to',
        );
        const init = to?.initializer;
        const expr = init == null ? undefined : ts.isJsxExpression(init) ? init.expression : init;
        if (expr != null) {
          const toText = expr.getText(sf);
          if (isLiteral(expr)) {
            if (isMappedPageLiteral(toText)) found.push(`${file} ${toText}`);
          } else {
            found.push(`${file} ${toText}`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

// The whole-app scan parses every CSMS page: it runs once and both checks read it.
let scanned: string[] | undefined;
function findings(): string[] {
  scanned ??= scanFindings();
  return scanned;
}

// Whole-app scans parse every file, which takes several seconds under the coverage run.
const FULL_SCAN_TIMEOUT_MS = 30_000;

function scanFindings(): string[] {
  const out: string[] = [];
  for (const [path, text] of Object.entries(SOURCES)) {
    const file = path.replace(/^\.\.\/\.\.\//, '');
    if (OWNERS.has(file) || file in PENDING) continue;
    out.push(...findRawEntityLinks(file, text));
  }
  return out;
}

describe('entity link guard', () => {
  it('reads the page prefixes of the route access map', () => {
    expect(PAGE_PREFIXES).toContain('/stations');
    expect(PAGE_PREFIXES).toContain('/invoices');
    expect(PAGE_PREFIXES.length).toBeGreaterThan(20);
  });

  it('links to a CSMS page only through EntityLink', { timeout: FULL_SCAN_TIMEOUT_MS }, () => {
    expect(findings().filter((f) => !(f in ALLOWED))).toEqual([]);
  });

  it('keeps no stale ALLOWED entry', { timeout: FULL_SCAN_TIMEOUT_MS }, () => {
    const all = new Set(findings());
    expect(Object.keys(ALLOWED).filter((k) => !all.has(k))).toEqual([]);
  });

  it('catches a raw link to a page of the map and a computed target', () => {
    const sample = [
      "import { Link } from 'react-router';",
      'export const A = (): React.JSX.Element => (',
      '  <div>',
      '    <Link to={`/stations/${id}`}>x</Link>',
      '    <Link to={`/sites/${id}?tab=layout`}>x</Link>',
      '    <CardListLink to={`/invoices/${id}`}>x</CardListLink>',
      '    <Link to={pathOf(id)}>x</Link>',
      '    <Link to="/stations/new">x</Link>',
      '    <Link to="/settings?tab=payment">x</Link>',
      '    <EntityLink to={`/stations/${id}`}>x</EntityLink>',
      '  </div>',
      ');',
    ].join('\n');
    expect(findRawEntityLinks('sample.tsx', sample)).toEqual([
      'sample.tsx `/stations/${id}`',
      'sample.tsx `/sites/${id}?tab=layout`',
      'sample.tsx `/invoices/${id}`',
      'sample.tsx pathOf(id)',
    ]);
  });
});
