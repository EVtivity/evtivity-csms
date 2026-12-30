// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { TEMPLATE_VARIABLE_MAX_LENGTHS } from '@evtivity/lib/template-limits';
import { isBootOwnedStationSetting } from '@evtivity/lib/station-data-plan';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError } from '@/lib/api';
import { byName, OCPP_16_KEYS, OCPP_21_VARIABLES } from '@/lib/ocpp-variables';
import { FieldError, FieldHint } from '@/components/ui/field-error';

export interface TemplateVariable {
  component: string;
  variable: string;
  /** OCPP 2.x variable instance (for example `Default`); 1.6 keys have none. */
  variableInstance?: string | null;
  value: string;
}

export type TemplateOcppVersion = '2.1' | '1.6';

export const BOOT_OWNED_ERROR_CODE = 'DATA_PLAN_SETTING_IN_TEMPLATE';

/** True when the API refused the template for a value the data plan sends at boot. */
export function isBootOwnedRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const body = error.body as { code?: unknown } | null;
  return body != null && typeof body === 'object' && body.code === BOOT_OWNED_ERROR_CODE;
}

function identity(v: TemplateVariable, version: TemplateOcppVersion): string {
  const instance = version === '1.6' ? '' : (v.variableInstance ?? '').trim();
  return `${v.component.trim()}\u0000${v.variable.trim()}\u0000${instance}`;
}

/** Indexes of rows that repeat an earlier row's component, variable and instance. */
export function duplicateVariableIndexes(
  variables: readonly TemplateVariable[],
  version: TemplateOcppVersion,
): Set<number> {
  const seen = new Set<string>();
  const dupes = new Set<number>();
  variables.forEach((v, i) => {
    if (v.variable.trim() === '') return;
    const key = identity(v, version);
    if (seen.has(key)) dupes.add(i);
    seen.add(key);
  });
  return dupes;
}

/** Indexes of rows without a variable, or on 2.1 without a component. The value may be empty. */
export function unfinishedVariableIndexes(
  variables: readonly TemplateVariable[],
  version: TemplateOcppVersion,
): Set<number> {
  return new Set(
    variables.flatMap((v, i) =>
      v.variable.trim() === '' || (version !== '1.6' && v.component.trim() === '') ? [i] : [],
    ),
  );
}

type VariableField = keyof typeof TEMPLATE_VARIABLE_MAX_LENGTHS;

const FIELD_NAMES = {
  component: 'configTemplates.component',
  variable: 'configTemplates.variable',
  variableInstance: 'configTemplates.variableInstance',
  value: 'common.value',
} as const satisfies Record<VariableField, string>;

/** The texts of a row that are longer than the API takes. */
export function tooLongVariableFields(v: TemplateVariable): VariableField[] {
  return (Object.keys(FIELD_NAMES) as VariableField[]).filter(
    // The instance is saved without the spaces around it.
    (field) =>
      (field === 'variableInstance' ? (v[field] ?? '').trim() : v[field]).length >
      TEMPLATE_VARIABLE_MAX_LENGTHS[field],
  );
}

/** The variables a save sends: filled rows, an instance only on 2.1 templates and when set. */
export function templateVariablesForSave(
  variables: readonly TemplateVariable[],
  version: TemplateOcppVersion,
): TemplateVariable[] {
  return variables
    .filter((v) =>
      version === '1.6' ? v.variable !== '' : v.component !== '' && v.variable !== '',
    )
    .map((v) => {
      const instance = (v.variableInstance ?? '').trim();
      const row: TemplateVariable = {
        component: v.component,
        variable: v.variable,
        value: v.value,
      };
      if (version !== '1.6' && instance !== '') row.variableInstance = instance;
      return row;
    });
}

interface Props {
  ocppVersion: TemplateOcppVersion;
  variables: TemplateVariable[];
  onChange: (next: TemplateVariable[]) => void;
  /** The last save was refused for boot-owned rows: those rows are marked. */
  bootOwnedRefused: boolean;
  /** Mark repeated and unfinished rows (after a save attempt). */
  showErrors: boolean;
}

/** The variable rows of the configuration template editor (create and edit). */
export function TemplateVariableRows({
  ocppVersion,
  variables,
  onChange,
  bootOwnedRefused,
  showErrors,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const componentNames = Object.keys(OCPP_21_VARIABLES).sort(byName);
  const duplicates = showErrors
    ? duplicateVariableIndexes(variables, ocppVersion)
    : new Set<number>();
  const unfinished = showErrors
    ? unfinishedVariableIndexes(variables, ocppVersion)
    : new Set<number>();

  function update(index: number, field: keyof TemplateVariable, val: string): void {
    const next = [...variables];
    const existing = next[index];
    if (existing == null) return;
    const updated: TemplateVariable = { ...existing, [field]: val };
    if (field === 'component') updated.variable = '';
    next[index] = updated;
    onChange(next);
  }

  function remove(index: number): void {
    onChange(variables.filter((_, i) => i !== index));
  }

  return (
    <>
      {variables.map((v, i) => {
        const bootOwned = isBootOwnedStationSetting(ocppVersion, v.component, v.variable);
        const tooLong = showErrors ? tooLongVariableFields(v) : [];
        const marked = (bootOwned && bootOwnedRefused) || duplicates.has(i);
        const valueAndRemove = (
          <div className="grid grid-cols-2 gap-2 [&>*:last-child:nth-child(odd)]:col-span-2 sm:flex">
            <Input
              placeholder={t('common.value')}
              aria-label={t('common.value')}
              value={v.value}
              invalid={marked || tooLong.includes('value')}
              onChange={(e) => {
                update(i, 'value', e.target.value);
              }}
            />
            <RemoveIconButton
              access="local"
              title={t('common.delete')}
              onClick={() => {
                remove(i);
              }}
            />
          </div>
        );
        return (
          <div key={i} className="space-y-1" data-testid={`template-variable-row-${String(i)}`}>
            {ocppVersion === '1.6' ? (
              <div className="grid grid-cols-2 gap-2 items-end">
                <Select
                  aria-label={t('configTemplates.selectKey')}
                  value={v.variable}
                  invalid={marked || unfinished.has(i)}
                  onChange={(e) => {
                    update(i, 'variable', e.target.value);
                  }}
                >
                  <option value="">{t('configTemplates.selectKey')}</option>
                  {OCPP_16_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </Select>
                {valueAndRemove}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 items-end md:grid-cols-4">
                <Combobox
                  aria-label={t('configTemplates.selectComponent')}
                  placeholder={t('configTemplates.selectComponent')}
                  value={v.component}
                  options={componentNames}
                  invalid={
                    marked ||
                    tooLong.includes('component') ||
                    (unfinished.has(i) && v.component.trim() === '')
                  }
                  onChange={(value) => {
                    update(i, 'component', value);
                  }}
                />
                <Combobox
                  aria-label={t('configTemplates.selectVariable')}
                  placeholder={t('configTemplates.selectVariable')}
                  value={v.variable}
                  options={OCPP_21_VARIABLES[v.component] ?? []}
                  invalid={
                    marked ||
                    tooLong.includes('variable') ||
                    (unfinished.has(i) && v.variable.trim() === '')
                  }
                  onChange={(value) => {
                    update(i, 'variable', value);
                  }}
                />
                <Input
                  aria-label={t('configTemplates.variableInstance')}
                  placeholder={t('configTemplates.variableInstance')}
                  value={v.variableInstance ?? ''}
                  invalid={marked || tooLong.includes('variableInstance')}
                  onChange={(e) => {
                    update(i, 'variableInstance', e.target.value);
                  }}
                />
                {valueAndRemove}
              </div>
            )}
            {bootOwned && (
              <FieldHint invalid={bootOwnedRefused}>
                {t('dataPlan.fromDataPlan')}: {t('dataPlan.fromDataPlanHint')}
              </FieldHint>
            )}
            {tooLong.map((field) => (
              <FieldError key={field}>
                {`${t(FIELD_NAMES[field])}: ${t('validation.maxLength', { max: TEMPLATE_VARIABLE_MAX_LENGTHS[field] })}`}
              </FieldError>
            ))}
            {duplicates.has(i) && <FieldError>{t('configTemplates.duplicateVariable')}</FieldError>}
            {unfinished.has(i) && (
              <FieldError>
                {t(
                  ocppVersion === '1.6'
                    ? 'configTemplates.unfinishedKey'
                    : 'configTemplates.unfinishedVariable',
                )}
              </FieldError>
            )}
          </div>
        );
      })}
    </>
  );
}
