// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import ts from 'typescript';

/**
 * An action with an icon and a label is drawn by its shared labeled button
 * (`components/<name>-button.tsx`), never by a `Button` with an inline icon
 * (`frontend/ui.md`, "Labeled action buttons"; owner request 2026-12-08: the
 * invoice header drew Print, Download, Resend, Mark Paid, Issue Credit Note and
 * Void by hand). This guard scans both apps for a `Button`, `<button>` or
 * `buttonVariants` link that holds a Lucide icon and a text label, and fails
 * when the icon is one a shared labeled button owns (`OWNED`), unless the
 * place is listed in `ALLOWED` with a reason.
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

/** Lucide icons a shared labeled button draws, with the component to use. */
const OWNED: Record<string, string> = {
  ArrowLeftRight: 'BillToButton',
  Banknote: 'RecordPaymentButton',
  Ban: 'VoidButton, BlockButton or RejectButton',
  Calculator: 'RecalculateButton',
  Check: 'ConfirmButton',
  CheckCircle: 'MarkPaidButton',
  CircleCheck: 'MarkPaidButton',
  CircleStop: 'StopButton',
  Copy: 'DuplicateButton',
  Download: 'DownloadButton or ExportButton',
  FileDown: 'TemplateButton',
  FileMinus: 'CreditNoteButton',
  FilePlus: 'GenerateButton',
  Link2: 'AttachButton',
  Mail: 'EmailButton',
  OctagonX: 'AbortButton',
  Play: 'StartButton',
  PlugZap: 'UseVehicleButton',
  Plus: 'CreateButton',
  Power: 'EnableButton',
  PowerOff: 'DisableButton',
  Printer: 'PrintButton',
  RefreshCw: 'RefreshButton',
  RotateCcw: 'ResetButton or RefundButton',
  Save: 'SaveButton',
  ShieldCheck: 'VerifyButton',
  Send: 'SendButton',
  SquarePen: 'EditButton',
  Star: 'MakeDefaultButton',
  StopCircle: 'StopButton',
  Trash2: 'RemoveButton',
  Unlink: 'DetachButton',
  Upload: 'UploadButton, PushButton or ImportButton',
};

/**
 * Inline icon buttons kept on purpose, as `<file>|<icon>`, with the reason.
 * Keep this list short: a new entry needs a reason a reviewer accepts.
 */
const ALLOWED: Record<string, string> = {
  'components/copyable-id.tsx|Check':
    'the copied mark of the shared copy control (CSMS and portal), not a confirm action',
  'components/layout/SiteLayout.tsx|Check': 'the Edit and Done toggle of the site layout edit mode',
  'components/layout/LiveOcppCommands.tsx|Play': 'the Pause and Resume toggle of the live OCPP log',
  'components/SchemaForm.tsx|Trash2':
    'compact xs remove control on an array item row of the OCPP command form',
  'components/ServerDown.tsx|RefreshCw':
    'Retry on the Unable to Connect page (CSMS and portal), outside the app layout',
  'components/StationConfigurationsTab.tsx|RotateCcw': 'Reboot Station, a one-off station command',
  'components/StationSecurity.tsx|RotateCcw':
    'Rotate Credentials, a one-off that toggles the password form',
  'components/legal/LegalDraftEditor.tsx|Send': 'Publish, a one-off legal document action',
  'components/pricing/PricingAssignmentTab.tsx|Plus':
    'Assign Pricing Group opens the assign page; it assigns an existing group, it creates nothing',
  'components/reservation/ReservationDetailsTab.tsx|Ban':
    'Cancel Reservation, a one-off behind its confirmation',
  'components/settings/SitePayoutAccountCard.tsx|Copy':
    'Copy Onboarding Link copies a link to the clipboard, it duplicates no record',
  'components/support/MessageThread.tsx|Download':
    'attachment file name chip inside a support message, not an action button',
  'components/user/UserSecurityTab.tsx|RefreshCw':
    'Generate Password beside the password field, a one-off',
  'pages/Users.tsx|Send': 'Resend Invite, a ghost button in a table row',
  'pages/SupportCaseDetail.tsx|Download':
    'portal attachment file name chip inside a support message, not an action button',
};

const BUTTON_TAGS = new Set(['Button', 'button']);
const LINK_TAGS = new Set(['Link', 'a']);

/** Local names of the Lucide icons a file imports, mapped to their Lucide names. */
function lucideImports(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements) {
    if (
      !ts.isImportDeclaration(st) ||
      !ts.isStringLiteral(st.moduleSpecifier) ||
      st.moduleSpecifier.text !== 'lucide-react'
    ) {
      continue;
    }
    const bindings = st.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      out.set(el.name.text, (el.propertyName ?? el.name).text);
    }
  }
  return out;
}

function classNameOf(tag: ts.JsxOpeningElement): string {
  for (const p of tag.attributes.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText() === 'className') {
      return p.initializer?.getText() ?? '';
    }
  }
  return '';
}

/**
 * A button's label children, looking through `ButtonPendingLabel` and every
 * `span` inside the button, so an icon drawn anywhere in the label is seen (the
 * portal Download My Data drew its icon inside the pending label, and the
 * station Configurations tab and the payout, SIM fetch and conformance buttons
 * put the icon or the label in a span of their own).
 */
function labelChildren(node: ts.JsxElement): ts.JsxChild[] {
  const out: ts.JsxChild[] = [];
  for (const c of node.children) {
    if (ts.isJsxText(c) && c.text.trim() === '') continue;
    const tag = ts.isJsxElement(c) ? c.openingElement.tagName.getText() : '';
    if (ts.isJsxElement(c) && (tag === 'ButtonPendingLabel' || tag === 'span')) {
      out.push(...labelChildren(c));
    } else {
      out.push(c);
      if (ts.isJsxExpression(c) && c.expression !== undefined) {
        out.push(...conditionalIcons(c.expression));
      }
    }
  }
  return out;
}

/**
 * The self-closing elements a conditional child can render (`a ? <X /> : <Y />`,
 * `cond && <X />`), so an icon chosen by a condition is seen too.
 */
function conditionalIcons(expr: ts.Expression): ts.JsxSelfClosingElement[] {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isJsxSelfClosingElement(e)) return [e];
  if (ts.isConditionalExpression(e)) {
    return [...conditionalIcons(e.whenTrue), ...conditionalIcons(e.whenFalse)];
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return conditionalIcons(e.right);
  }
  return [];
}

/**
 * Buttons that draw an owned icon and a label by hand, as `<file>:<line> <icon>`
 * plus the component to use.
 */
export function inlineIconButtons(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const icons = lucideImports(sf);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement;
      const name = tag.tagName.getText();
      const isButton =
        BUTTON_TAGS.has(name) ||
        (LINK_TAGS.has(name) && classNameOf(tag).includes('buttonVariants'));
      if (isButton) {
        const kids = labelChildren(node);
        const icon = kids
          .filter((c): c is ts.JsxSelfClosingElement => ts.isJsxSelfClosingElement(c))
          .map((c) => icons.get(c.tagName.getText()))
          .find((i) => i !== undefined);
        const hasLabel = kids.some(
          (c) =>
            (ts.isJsxText(c) && c.text.trim() !== '') ||
            (ts.isJsxExpression(c) &&
              c.expression !== undefined &&
              conditionalIcons(c.expression).length === 0),
        );
        const use = icon === undefined ? undefined : OWNED[icon];
        if (icon !== undefined && use !== undefined && hasLabel) {
          const line = sf.getLineAndCharacterOfPosition(tag.getStart()).line + 1;
          problems.push(`${file}:${String(line)} ${icon} (use ${use})`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

/** Strips the glob prefix so both apps report `components/...` and `pages/...`. */
function relative(path: string): string {
  return path.replace(/^(\.\.\/)+(portal\/src\/)?/, '');
}

/** The shared button files and the UI primitives draw their own icons. */
function isSharedFile(file: string): boolean {
  return /^components\/[a-z-]+-button\.tsx$/.test(file) || file.startsWith('components/ui/');
}

// Each source is parsed once and shared by the scans and the exception check.
const parsed = new Map<string, string[]>();
function problemsOf(path: string, source: string): string[] {
  let problems = parsed.get(path);
  if (problems == null) {
    problems = inlineIconButtons(relative(path), source);
    parsed.set(path, problems);
  }
  return problems;
}

function scan(sources: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [path, source] of Object.entries(sources)) {
    const file = relative(path);
    if (isSharedFile(file)) continue;
    for (const problem of problemsOf(path, source)) {
      const icon = problem.split(' ')[1] ?? '';
      if (!(`${file}|${icon}` in ALLOWED)) problems.push(problem);
    }
  }
  return problems;
}

describe('labeled action buttons', () => {
  it('scan the CSMS and portal sources', () => {
    expect(Object.keys(CSMS_SOURCES).length).toBeGreaterThan(100);
    expect(Object.keys(PORTAL_SOURCES).length).toBeGreaterThan(30);
  });

  // Each scan parses every source file of the app; under coverage in CI it outgrew the 5 s default.
  it('draw CSMS actions with an owned icon through their shared button', () => {
    expect(scan(CSMS_SOURCES)).toEqual([]);
  }, 30_000);

  it('draw portal actions with an owned icon through their shared button', () => {
    expect(scan(PORTAL_SOURCES)).toEqual([]);
  }, 30_000);

  it('keeps every allowed exception in use', () => {
    const all = { ...CSMS_SOURCES, ...PORTAL_SOURCES };
    const found = new Set<string>();
    for (const [path, source] of Object.entries(all)) {
      const file = relative(path);
      for (const problem of problemsOf(path, source)) {
        found.add(`${file}|${problem.split(' ')[1] ?? ''}`);
      }
    }
    expect(Object.keys(ALLOWED).filter((key) => !found.has(key))).toEqual([]);
  }, 30_000);

  it('flags an icon chosen by a condition next to a label, and skips a conditional icon alone', () => {
    const head = "import { RefreshCw, Send } from 'lucide-react';\n";
    expect(
      inlineIconButtons(
        'a.tsx',
        `${head}const a = <Button>{busy ? <ButtonSpinner /> : <RefreshCw />}{t('x')}</Button>;`,
      ),
    ).toEqual(['a.tsx:2 RefreshCw (use RefreshButton)']);
    expect(
      inlineIconButtons('b.tsx', `${head}const b = <Button>{busy && <Send />}{t('x')}</Button>;`),
    ).toEqual(['b.tsx:2 Send (use SendButton)']);
    expect(
      inlineIconButtons(
        'c.tsx',
        `${head}const c = <Button size="icon">{busy ? <ButtonSpinner /> : <Send />}</Button>;`,
      ),
    ).toEqual([]);
  });

  it('flags a hand-drawn icon and label, also inside the pending label or any span, and skips icon-only and shared buttons', () => {
    const source = [
      "import { Download, Printer as PrintIcon, Eye } from 'lucide-react';",
      'const a = <Button variant="outline"><Download className="h-4 w-4" />{t(\'common.download\')}</Button>;',
      'const b = <button type="button"><PrintIcon />Print</button>;',
      'const c = <Link to="/x" className={buttonVariants()}><Download />{t(\'common.download\')}</Link>;',
      'const d = <Button size="icon" aria-label={t(\'common.download\')}><Download /></Button>;',
      "const e = <Button><Eye />{t('common.view')}</Button>;",
      "const f = <DownloadButton label={t('common.download')} onClick={go} />;",
      'const g = <Link to="/x"><Download />{t(\'common.download\')}</Link>;',
      'const h = <Button className="relative"><ButtonPendingLabel pending={busy}><span className="flex items-center"><Download />{t(\'common.download\')}</span></ButtonPendingLabel></Button>;',
      'const i = <Button variant="outline"><Download className="h-4 w-4" /><span className="sm:sr-only">{t(\'common.download\')}</span></Button>;',
      "const j = <Button className=\"relative\">{busy && <ButtonSpinner />}<span className={busy ? 'invisible' : ''}><span className=\"flex\"><Download />{t('common.download')}</span></span></Button>;",
      'const k = <Button size="icon" aria-label={t(\'common.download\')}><span><Download /></span></Button>;',
    ].join('\n');
    expect(inlineIconButtons('sample.tsx', source)).toEqual([
      'sample.tsx:2 Download (use DownloadButton or ExportButton)',
      'sample.tsx:3 Printer (use PrintButton)',
      'sample.tsx:4 Download (use DownloadButton or ExportButton)',
      'sample.tsx:9 Download (use DownloadButton or ExportButton)',
      'sample.tsx:10 Download (use DownloadButton or ExportButton)',
      'sample.tsx:11 Download (use DownloadButton or ExportButton)',
    ]);
  });
});
