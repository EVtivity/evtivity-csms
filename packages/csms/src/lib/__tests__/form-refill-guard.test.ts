// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

/**
 * An open form keeps what the user typed. The forms of the Load Management tab
 * filled their fields in an effect on the record object (`[open, panel]`), and
 * the tab reads its records every 5 seconds: a new object of the same panel put
 * the stored values back while the user typed, and Save stored them with
 * "Saved successfully". An effect that fills state from an object depends on
 * the id of the record (`[open, panel?.id]`), and a form holds its values with
 * `useLoadedValues` (`hooks/use-loaded-values.ts`): an edited field stays, an
 * untouched one follows the record.
 *
 * A save of a stored record sends what the user edited: a page copied the record
 * into its state at the click on Edit and sent all of it, so it put back every
 * field another user had changed meanwhile, prices included. A form of a record
 * holds its values with `useLoadedValues` and sends `changedFields(body, loaded
 * body)`. The API keeps what a save leaves out and checks the result under the
 * lock of the record. A list or a document that is one value goes with `base`,
 * what the form loaded, and the API applies the difference. `mergeOntoStored`
 * reads the record right before the save, for the few saves that stay whole.
 *
 * What was typed for one record never reaches another: a form of a record names
 * it (`recordId`), and a route with a parameter is a `RecordPage`, which starts
 * again with another record (Prev and Next kept the page and its open form).
 */

const SOURCES = import.meta.glob<string>(
  [
    '../../**/*.{ts,tsx}',
    '../../../../portal/src/**/*.{ts,tsx}',
    '!**/__tests__/**',
    '!../../../../portal/src/**/__tests__/**',
  ],
  { query: '?raw', import: 'default', eager: true },
);

/** Effects that set state from an object on purpose: file, dependency, reason. */
const ALLOWED: Record<string, string> = {
  'csms/components/SiteMaintenanceTab.tsx [live]':
    'the window being edited, for its state; the fields of its form are filled once per window id',
  'csms/components/StationImages.tsx [selectedImage]':
    'the picture on screen by its id, no field; the caption is held by useLoadedValues',
  'csms/components/ai/AiPanel.tsx [request]': 'a new question asked from a page, no stored record',
  'csms/components/settings/AutochargeSettings.tsx [settings]':
    'a switch that saves at once, nothing is typed',
  'csms/components/settings/RfidSelfServiceSettings.tsx [settings]':
    'a switch that saves at once, nothing is typed',
};

/**
 * Effects that put a stored value of any kind into state on purpose. The
 * minimum power of a station was a text, so the rule for objects missed it:
 * another person's change replaced what was being typed.
 */
const RESETS: Record<string, string> = {
  'csms/components/StationImages.tsx [selectedIndex]':
    'the place of the picture on screen, no field',
  'csms/components/load-management/LoadManagement.tsx [deepLinkStationId]':
    'the station a link opens, no field',
  'csms/components/settings/AiOpsSettings.tsx [opsEnabledStored]':
    'a switch that saves at once, nothing is typed',
};

/** Files that save a record and keep values of it in plain state on purpose: file, values, reason. */
const COPIES: Record<string, readonly [values: string, reason: string]> = {
  'csms/components/support/CaseInfoSidebar.tsx': [
    'caseDetail.status stored.status',
    'the status the user saw when choosing, sent only as expectedStatus for the server to compare',
  ],
  'csms/components/StationImages.tsx': [
    'selectedImage.fileName image.fileName file.name',
    'the names in the upload progress and in the note about a deleted picture, never saved',
  ],
  'csms/components/TemplateEditPanel.tsx': [
    'template.subject template.bodyHtml',
    'the save names what was loaded (`base`), and the API keeps what this user did not edit',
  ],
  'csms/components/ai/AiConfigFields.tsx': [
    'stored.provider stored.model stored.effort stored.tone stored.systemPrompt',
    'the own AI settings of the user: nobody else writes them',
  ],
  'csms/components/ai/ConversationList.tsx': ['c.title', 'the only field of its save'],
  'csms/components/fleet/DepartureDialog.tsx': [
    'site.timezone',
    'the time zone of the depot picked, which the save does not send',
  ],
  'csms/components/fleet/FleetCardsTab.tsx': [
    'card.label card.isActive card.monthlyLimitCents card.chargeScope card.chargeSiteIds cardMember(card) cardUsageInputs(card)',
    'the card is a copy of the click on Edit, and the save sends what differs from that copy',
  ],
  'csms/components/reservation/ReservationDetailsTab.tsx': [
    'feeNow.grossCents feeNow.currency',
    'the fee as it was shown when the operator agreed to it: the API refuses another one',
  ],
  'csms/components/profile/ProfilePasskeys.tsx': [
    'credential.name c.name',
    'the only field of its save',
  ],
  'csms/components/settings/LocalControllerCaSettings.tsx': [
    'ca.dnsSuffix',
    'the only field of its save',
  ],
  'csms/components/station/StationWebPaymentsCard.tsx': [
    'config.qrCodeQualityStatus',
    'what the station answered to the save',
  ],
  'csms/components/station/limit-check/StationLimitCheckSection.tsx': [
    'm.method',
    'the method of the button that was clicked',
  ],
  'csms/components/token/TokenDetailsTab.tsx': [
    'token.prepaidBalanceCents',
    'a changed balance is sent with the balance the form was opened with (409 when a session debited it meanwhile)',
  ],
  'csms/components/settings/AiOpsSettings.tsx': ['opsEnabledStored', 'a switch that saves at once'],
  'csms/hooks/use-settings-save.ts': [
    'holdsOlderValue(base) seen.stored',
    'the stored value of a settings conflict',
  ],
  'csms/pages/OcppEvents.tsx': [
    'field.recipient',
    'follows the stored recipient while it is unedited, and is sent when it was edited',
  ],
  'csms/pages/SupportCaseDetail.tsx': ['payment.currency', 'the text of a refund refusal'],
  'portal/components/account/AccountPasskeys.tsx': [
    'credential.name c.name',
    'the only field of its save',
  ],
  'portal/components/account/AccountRfidCards.tsx': ['token.label', 'the only field of its save'],
  'portal/pages/PaymentMethods.tsx': ['session.provider', 'the payment setup that was started'],
  'portal/pages/SessionDetail.tsx': ['session.vehicle', 'the only field of its save'],
};

/** Files with `useLoadedValues` of a record that save all of it on purpose. */
const WHOLE_SAVES: Record<string, string> = {
  'csms/components/SiteMaintenanceTab.tsx': 'sends what differs from the window, field by field',
  'csms/components/ai/usage/SiteAiCard.tsx': 'one field',
  'csms/components/fleet/DepartureDialog.tsx':
    'sends what differs from the loaded departure, date and time as one value',
  'csms/components/legal/LegalDraftEditor.tsx':
    'names the version it was loaded with: 409 when another user saved meanwhile',
  'csms/components/load-management/StationLimitSettingsForm.tsx':
    'sends the edited picks, and the mode with a method that needs it',
  'csms/components/driver/DriverInvoiceTemplateCard.tsx': 'one field',
  'csms/components/legal/LegalRequirementCard.tsx': 'one field',
  'csms/components/local-controllers/LocalControllerDelegationTab.tsx': 'one field',
  'csms/components/settings/AiInsightsScopeCard.tsx':
    'sends the mode when it was picked, and the sites and stations that were switched',
  'csms/components/settings/DataRetentionSettings.tsx': 'sends the edited keys',
  'csms/components/settings/PaymentTerminalSettings.tsx':
    'sends what differs from the stored settings, field by field',
  'csms/components/site/SiteDataPlanCard.tsx': 'one field',
  'csms/components/station/StationDataPlanCard.tsx': 'one field',
  'portal/components/account/AccountNotificationPrefs.tsx':
    'sends the cells that differ from the loaded choices, and a channel switch only after All',
};

/** Calls that take one plain value, which is no object. */
const PLAIN = new Set(['String', 'Number', 'Boolean']);

/** The state setters of a component or hook: the second item of `useState` and `useLoadedValues`. */
function setterNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer != null &&
      ts.isCallExpression(node.initializer) &&
      /(?:^|\.)use(?:State|LoadedValues)$/.test(node.initializer.expression.getText(sf))
    ) {
      const setter = node.name.elements[1];
      if (setter != null && ts.isBindingElement(setter)) names.add(setter.name.getText(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

const nameOf = (node: ts.Node, sf: ts.SourceFile): string => node.getText(sf).replace(/\?\./g, '.');

/**
 * The dependency is read as an object in the values a setter gets: `x.name`,
 * `x['name']` or `toForm(x)`. A method call (`x.split(',')`, `set.add(x)`) works
 * on plain values as well and does not count.
 */
function readsObject(value: ts.Node, dep: string, sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) &&
      nameOf(node, sf) === dep
    ) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        found ||= !(ts.isCallExpression(parent.parent) && parent.parent.expression === parent);
      } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
        found = true;
      } else if (
        ts.isCallExpression(parent) &&
        parent !== value.parent &&
        ts.isIdentifier(parent.expression)
      ) {
        found ||= parent.expression !== node && !PLAIN.has(parent.expression.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(value);
  return found;
}

function refills(file: string, source: string): string[] {
  if (!source.includes('Effect(')) return [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const setters = setterNames(sf);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      /(?:^|\.)use(?:Layout)?Effect$/.test(node.expression.getText(sf))
    ) {
      const [callback, deps] = node.arguments;
      if (callback != null && deps != null && ts.isArrayLiteralExpression(deps)) {
        // The translation function is no record.
        const names = deps.elements.map((d) => nameOf(d, sf)).filter((name) => name !== 't');
        const hit = new Set<string>();
        const calls = (inner: ts.Node): void => {
          if (ts.isCallExpression(inner) && setters.has(inner.expression.getText(sf))) {
            for (const name of names) {
              if (inner.arguments.some((arg) => readsObject(arg, name, sf))) hit.add(name);
            }
          }
          ts.forEachChild(inner, calls);
        };
        calls(callback);
        for (const name of hit) found.push(`${file} [${name}]`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/**
 * The dependencies a setter of an effect takes as they are: `setKw(saved)` in
 * `[saved]`. An updater (`setKw((typed) => ...)`) sees what was typed and does
 * not count.
 */
function resets(file: string, source: string): string[] {
  if (!SAVES.test(source) || !source.includes('Effect(')) return [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const setters = setterNames(sf);
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      /(?:^|\.)use(?:Layout)?Effect$/.test(node.expression.getText(sf))
    ) {
      const [callback, deps] = node.arguments;
      if (callback != null && deps != null && ts.isArrayLiteralExpression(deps)) {
        const names = new Set(deps.elements.filter(ts.isIdentifier).map((d) => d.text));
        const take = (value: ts.Node): void => {
          if (ts.isFunctionLike(value)) return;
          if (ts.isIdentifier(value) && names.has(value.text) && value.text !== 't') {
            const { parent } = value;
            const read =
              (ts.isPropertyAccessExpression(parent) && parent.expression === value) ||
              (ts.isElementAccessExpression(parent) && parent.expression === value);
            // Fields of an object are the rule of `refills`; a method is a text or a list.
            if (
              !read ||
              (ts.isCallExpression(parent.parent) && parent.parent.expression === parent)
            )
              found.add(`${file} [${value.text}]`);
          }
          ts.forEachChild(value, take);
        };
        const calls = (inner: ts.Node): void => {
          if (ts.isCallExpression(inner) && setters.has(inner.expression.getText(sf))) {
            inner.arguments.forEach(take);
          }
          ts.forEachChild(inner, calls);
        };
        calls(callback);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...found];
}

/** Writes a stored record: a PATCH or a PUT. */
const SAVES = /\bapi\s*\.(?:patch|put)\b/;
/** The answer of a request, an error and the language are no records a user edits. */
const NO_RECORD = /^(?:answer|created|data|err|error|i18n|last|reply|res|result|saved|sent)$/;
/** What is no field of a record a user edits: its ids, and the text of a failed or finished request. */
const NO_FIELD = /^(?:id|\w*Id|key|length|message|target|currentTarget|data|value|checked|files)$/;

const CONSTANT = /^(?:[A-Z][A-Z_0-9]*|undefined)$/;
/** A state name that says it only starts from the value: an open flag, a start tab. */
const START_VALUE = /^initial[A-Z]/;

/**
 * The record values a file that saves records puts into plain state:
 * `setName(site.name)` at the click on Edit, `useState(site.name)`,
 * `useState(stored)`, `setForm(toForm(site))` or `setName(names.get(site.id))`,
 * also while the component renders.
 */
function copiedValues(file: string, source: string): string[] {
  if (!SAVES.test(source)) return [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const states = new Set<string>();
  const found = new Set<string>();
  // The portal shows a driver the own records, so its entries name plain fields only.
  const helpers = !file.startsWith('portal/');
  const read = (value: ts.Node, initial = false): void => {
    // A nested handler or updater reads its own arguments.
    if (ts.isFunctionLike(value)) return;
    if (ts.isCallExpression(value) && helpers) {
      const { expression: called } = value;
      const [first] = value.arguments;
      if (ts.isPropertyAccessExpression(called) && called.name.text === 'get') {
        found.add(called.getText(sf));
        return;
      }
      if (
        ts.isIdentifier(called) &&
        !PLAIN.has(called.text) &&
        // A message and a formatted text are no form.
        !/^(?:t$|format[A-Z])/.test(called.text) &&
        first != null &&
        ts.isIdentifier(first) &&
        !NO_RECORD.test(first.text) &&
        !CONSTANT.test(first.text)
      ) {
        found.add(`${called.text}(${first.text})`);
        return;
      }
    }
    if (
      ts.isPropertyAccessExpression(value) &&
      !(ts.isCallExpression(value.parent) && value.parent.expression === value) &&
      // An id picks a record. As the first value of a field it is a field.
      !(initial ? /^(?:id|key|length)$/ : NO_FIELD).test(value.name.text)
    ) {
      const root = value.expression.getText(sf);
      if (NO_RECORD.test(root)) return;
      found.add(nameOf(value, sf));
      return;
    }
    ts.forEachChild(value, (child) => {
      read(child, initial);
    });
  };
  const collect = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer != null &&
      ts.isCallExpression(node.initializer) &&
      /(?:^|\.)useState$/.test(node.initializer.expression.getText(sf))
    ) {
      const setter = node.name.elements[1];
      if (setter != null && ts.isBindingElement(setter)) states.add(setter.name.getText(sf));
      const [initial] = node.initializer.arguments;
      const start = initial != null && ts.isArrowFunction(initial) ? initial.body : initial;
      if (start != null && ts.isIdentifier(start) && helpers) {
        // A constant and a start value are no record.
        if (!CONSTANT.test(start.text) && !START_VALUE.test(start.text)) {
          found.add(start.text);
        }
      } else if (start != null) read(start, true);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const calls = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && states.has(node.expression.getText(sf))) {
      node.arguments.forEach((argument) => {
        read(argument);
      });
    }
    ts.forEachChild(node, calls);
  };
  calls(sf);
  return [...found];
}

/** The save of one setting: `api.put(url, { value })`. */
const ONE_SETTING =
  /\bapi\s*\.put(?:<[^>(]*>)?\([^;{]*(?:\$\{[^}]*\}[^;{]*)?\{ value(?:: [^,}]+)? \}/g;

/** A form of a record that saves all of its values. */
function savesWhole(source: string): boolean {
  return (
    SAVES.test(source.replace(ONE_SETTING, '')) &&
    /useLoadedValues[<(]/.test(source) &&
    // The settings keys are written one by one, the edited ones only.
    !/\b(?:changedFields|mergeOntoStored|useSettingsSave|useSaveKeys)\(/.test(source) &&
    // A list or a document goes with what the form loaded.
    !/\bbase(?:: \{|: base\b)/.test(source)
  );
}

/** Each `useLoadedValues` call, and whether it names its record. */
function loadedValuesCalls(file: string, source: string): { file: string; named: boolean }[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const calls: { file: string; named: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(sf) === 'useLoadedValues') {
      const options = node.arguments[2];
      const named =
        options != null &&
        ts.isObjectLiteralExpression(options) &&
        options.properties.some((p) => p.name?.getText(sf) === 'recordId');
      calls.push({ file, named });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

const files = Object.entries(SOURCES).map(
  ([path, source]) =>
    [
      path
        .replace(/^(?:\.\.\/)+portal\/src\//, 'portal/')
        .replace(/^\.\.\/\.\.\//, 'csms/')
        .replace(/^\.\.\//, 'csms/lib/'),
      source,
    ] as const,
);

describe('a form that is open', () => {
  it('is not filled again by an effect on a record object, in both apps', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.some(([file]) => file.startsWith('portal/'))).toBe(true);
    const hits = files.flatMap(([file, source]) => refills(file, source));
    expect(hits.filter((hit) => ALLOWED[hit] == null)).toEqual([]);
    // An entry whose effect is gone leaves the list.
    expect(Object.keys(ALLOWED).filter((hit) => !hits.includes(hit))).toEqual([]);
  }, 30_000);

  it('never puts a stored value over what is being typed in an effect', () => {
    const hits = files
      .filter(([file]) => file.startsWith('csms/'))
      .flatMap(([file, source]) => resets(file, source))
      .filter((hit) => ALLOWED[hit] == null);
    expect(hits.filter((hit) => RESETS[hit] == null)).toEqual([]);
    expect(Object.keys(RESETS).filter((hit) => !hits.includes(hit))).toEqual([]);
    const form = (effect: string): string =>
      `function F() { const [kw, setKw] = useState(''); useEffect(${effect}); api.put(url, { kw }); }`;
    const count = (effect: string): number => resets('x', form(effect)).length;
    expect(count('() => { setKw(saved); }, [saved]')).toBe(1);
    expect(count("() => { setKw(key === '' ? [] : key.split(',')); }, [key]")).toBe(1);
    expect(count("() => { setKw((typed) => (typed === '' ? saved : typed)); }, [saved]")).toBe(0);
    expect(count("() => { setKw(''); }, [open]")).toBe(0);
  }, 30_000);

  it('is not built again by a key that changes with every write of the record', () => {
    const keys = files.flatMap(([file, source]) =>
      [...source.matchAll(/<[A-Z]\w*\s[^<>]{0,200}?\bkey=\{[^}]{0,80}\bupdatedAt\b/g)].map(
        () => file,
      ),
    );
    expect(keys).toEqual([]);
  });

  it('belongs to one record: useLoadedValues names it outside the company settings', () => {
    // The company settings are one record.
    const forms = files.filter(
      ([file, source]) =>
        !file.startsWith('csms/components/settings/') &&
        !file.startsWith('csms/hooks/') &&
        /useLoadedValues[<(]/.test(source),
    );
    expect(forms.length).toBeGreaterThan(5);
    expect(
      forms.flatMap(([file, source]) => loadedValuesCalls(file, source)).filter((c) => !c.named),
    ).toEqual([]);
    expect(loadedValuesCalls('x', 'useLoadedValues({ a: 1 });')[0]?.named).toBe(false);
    expect(
      loadedValuesCalls('x', 'useLoadedValues(v, undefined, { recordId: id });')[0]?.named,
    ).toBe(true);
  });

  it('sends the edited fields only, so an untouched one never puts back another change', () => {
    const copies = files
      .map(([file, source]) => [file, copiedValues(file, source).sort().join(' ')] as const)
      .filter(([, values]) => values !== '');
    const allowed = Object.entries(COPIES).map(([file, [values]]) => [
      file,
      values.split(' ').sort().join(' '),
    ]);
    expect(Object.fromEntries(copies)).toEqual(Object.fromEntries(allowed));
    const whole = files.filter(([, source]) => savesWhole(source)).map(([file]) => file);
    expect(whole.filter((file) => WHOLE_SAVES[file] == null)).toEqual([]);
    expect(Object.keys(WHOLE_SAVES).filter((file) => !whole.includes(file))).toEqual([]);
  }, 30_000);

  it('is found when it saves a copy of the record', () => {
    const page = (code: string): string =>
      `function F() { const [name, setName] = useState(''); ${code} api.patch('/v1/x', { name }); }`;
    const hits = (code: string): number => copiedValues('x', page(code)).length;
    expect(hits('function startEdit() { setName(tariff.pricePerKwh ?? ""); }')).toBe(1);
    expect(hits("const [price, setPrice] = useState(tariff?.price ?? '');")).toBe(1);
    expect(hits('const [price, setPrice] = useState(() => toText(tariff.price));')).toBe(1);
    expect(hits('const f = (e) => { setName(e.target.value); };')).toBe(0);
    expect(hits('function open() { setName(tariff.id); }')).toBe(0);
    expect(hits('function open() { setName(tariff.groupId); }')).toBe(0);
    expect(hits("const [panel, setPanel] = useState(controller.panelId ?? '');")).toBe(1);
    expect(hits('const [plan, setPlan] = useState(current);')).toBe(1);
    expect(hits('const [open, setOpen] = useState(initialOpen);')).toBe(0);
    expect(hits('const [mode, setMode] = useState(DEFAULT_MODE);')).toBe(0);
    expect(hits('function edit() { setName(toForm(tariff)); }')).toBe(1);
    expect(hits("if (key !== shown) { setName(names.get(key) ?? ''); }")).toBe(1);
    expect(hits('const f = (err) => { setName(textOf(err)); };')).toBe(0);
    expect(copiedValues('x', 'function F() { setName(tariff.name); }')).toEqual([]);
    const form = 'useLoadedValues(toForm(site), undefined, { recordId: site.id });';
    expect(savesWhole(`${form} api.patch(url, body)`)).toBe(true);
    expect(savesWhole(`${form} api.patch(url, changedFields(body, loaded))`)).toBe(false);
    expect(savesWhole(`${form} api.put(\`/v1/settings/\${KEY}\`, { value })`)).toBe(false);
    expect(savesWhole(`${form} api.put(url, { value, other })`)).toBe(true);
    expect(savesWhole(`${form} api.put(url, { names, base: { names: base } })`)).toBe(false);
  });

  it('starts again with another record on every route with a parameter, in both apps', () => {
    for (const app of ['csms/App.tsx', 'portal/App.tsx']) {
      const source = files.find(([file]) => file === app)?.[1] ?? '';
      const routes = source.split('<Route').filter((r) => /^\s+path="[^"]*:/.test(r));
      expect(routes.length).toBeGreaterThan(10);
      expect(routes.filter((r) => !/element=\{\s*<RecordPage>/.test(r))).toEqual([]);
    }
  });

  it('is found when it fills its fields from the record', () => {
    const form = (effect: string): string =>
      `function F() { const [name, setName] = useState(''); useEffect(${effect}); }`;
    const hits = (effect: string): number => refills('x', form(effect)).length;
    expect(hits('() => { if (open) setName(panel.name); }, [open, panel]')).toBe(1);
    expect(hits("() => { setName(panel?.name ?? ''); }, [open, panel]")).toBe(1);
    expect(hits('() => { setName(String(data.config.name)); }, [data?.config]')).toBe(1);
    expect(hits('() => { setName(toForm(panel)); }, [panel]')).toBe(1);
    expect(hits('() => { setName(panel.name); }, [open, panel?.id]')).toBe(0);
    expect(hits('() => { setName(saved); }, [saved]')).toBe(0);
    expect(hits('() => { setName(String(saved)); }, [saved]')).toBe(0);
    expect(hits("() => { setName(key.split(',')); }, [key]")).toBe(0);
  });
});
