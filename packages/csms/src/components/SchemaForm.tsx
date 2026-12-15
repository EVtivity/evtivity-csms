// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { DisclosureButton } from '@/components/ui/disclosure-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import type { ResolvedField } from '@/lib/ocpp-schema';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { FieldError } from '@/components/ui/field-error';
import { CheckboxField } from '@/components/ui/checkbox-field';

interface SchemaFormProps {
  fields: ResolvedField[];
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  errors?: Record<string, string>;
}

export function SchemaForm({
  fields,
  values,
  onChange,
  errors = {},
}: SchemaFormProps): React.JSX.Element {
  const { t } = useTranslation();

  if (fields.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('commands.noParametersRequired')}</p>;
  }

  return (
    <div className="space-y-4">
      {fields.map((field) => (
        <FieldRenderer
          key={field.name}
          field={field}
          value={values[field.name]}
          path={field.name}
          errors={errors}
          onChange={(val) => {
            onChange({ ...values, [field.name]: val });
          }}
        />
      ))}
    </div>
  );
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value != null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return [];
}

function FieldRenderer({
  field,
  value,
  path,
  errors,
  onChange,
}: {
  field: ResolvedField;
  value: unknown;
  path: string;
  errors: Record<string, string>;
  onChange: (val: unknown) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const error = errors[path];
  const invalid = error != null;
  const id = fieldId(path);
  switch (field.kind) {
    case 'enum':
      return (
        <FieldWrapper id={id} field={field} error={error}>
          <Select
            id={id}
            value={asString(value)}
            onChange={(e) => {
              onChange(e.target.value);
            }}
            invalid={invalid}
          >
            <option value="">{t('common.select')}</option>
            {field.enumValues?.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </Select>
        </FieldWrapper>
      );

    case 'datetime':
      return (
        <FieldWrapper id={id} field={field} error={error}>
          <DateTimeInput
            id={id}
            seconds
            value={asString(value)}
            invalid={error != null}
            onChange={(next) => {
              onChange(next);
            }}
          />
        </FieldWrapper>
      );

    case 'integer':
      return (
        <FieldWrapper id={id} field={field} error={error}>
          <Input
            id={id}
            type="number"
            step="1"
            value={asString(value)}
            invalid={invalid}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
        </FieldWrapper>
      );

    case 'number':
      return (
        <FieldWrapper id={id} field={field} error={error}>
          <DecimalInput
            id={id}
            value={asString(value)}
            invalid={invalid}
            onChange={onChange}
            allowNegative
          />
        </FieldWrapper>
      );

    case 'boolean':
      return (
        <div className="space-y-1">
          <CheckboxField
            id={id}
            label={
              <span className="text-sm">
                {field.name}
                {field.required && (
                  <span className="ml-0.5 text-destructive" aria-hidden="true">
                    *
                  </span>
                )}
              </span>
            }
            labelClassName="font-normal leading-5"
            checked={Boolean(value)}
            error={invalid}
            aria-invalid={invalid || undefined}
            aria-describedby={
              [invalid ? `${id}-error` : null, field.description != null ? `${id}-help` : null]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onChange={(e) => {
              onChange(e.target.checked);
            }}
          />
          {error != null && <FieldError id={`${id}-error`}>{error}</FieldError>}
          {field.description != null && (
            <p id={`${id}-help`} className="text-xs text-muted-foreground">
              {field.description}
            </p>
          )}
        </div>
      );

    case 'object':
      return (
        <ObjectFieldRenderer
          field={field}
          value={asRecord(value)}
          path={path}
          errors={errors}
          onChange={onChange}
        />
      );

    case 'array':
      return (
        <ArrayFieldRenderer
          field={field}
          value={asArray(value)}
          path={path}
          errors={errors}
          onChange={onChange}
        />
      );

    default:
      return (
        <FieldWrapper id={id} field={field} error={error}>
          <Input
            id={id}
            value={asString(value)}
            invalid={invalid}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
        </FieldWrapper>
      );
  }
}

function fieldId(path: string): string {
  return `schema-field-${path.replaceAll('.', '-')}`;
}

function FieldWrapper({
  id,
  field,
  error,
  as,
  children,
}: {
  id: string;
  field: ResolvedField;
  error?: string | undefined;
  as?: 'group' | undefined;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <FormField
      id={id}
      label={field.name}
      required={field.required}
      error={error}
      help={field.description}
      as={as}
      compact
    >
      {children}
    </FormField>
  );
}

function hasNestedError(errors: Record<string, string>, path: string): boolean {
  const prefix = `${path}.`;
  return Object.keys(errors).some((key) => key === path || key.startsWith(prefix));
}

function ObjectFieldRenderer({
  field,
  value,
  path,
  errors,
  onChange,
}: {
  field: ResolvedField;
  value: Record<string, unknown>;
  path: string;
  errors: Record<string, string>;
  onChange: (val: unknown) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(field.required);
  const error = errors[path];
  const forceExpanded = hasNestedError(errors, path);

  if (field.objectFields == null || field.objectFields.length === 0) {
    return (
      <FieldWrapper id={fieldId(path)} field={field} error={error} as="group">
        <p className="text-sm text-muted-foreground">n/a</p>
      </FieldWrapper>
    );
  }

  return (
    <fieldset className="border border-input rounded-md p-3 space-y-3">
      <DisclosureButton
        open={expanded || forceExpanded}
        onOpenChange={setExpanded}
        className="text-sm font-medium"
      >
        <span>
          {field.name}
          {field.required && <span className="text-destructive ml-0.5">*</span>}
        </span>
      </DisclosureButton>
      {error != null && <FieldError>{error}</FieldError>}
      {field.description != null && (
        <p className="text-xs text-muted-foreground">{field.description}</p>
      )}
      {(expanded || forceExpanded) && (
        <div className="space-y-4 pl-4 border-l border-input">
          {field.objectFields.map((subField) => (
            <FieldRenderer
              key={subField.name}
              field={subField}
              value={value[subField.name]}
              path={`${path}.${subField.name}`}
              errors={errors}
              onChange={(val) => {
                onChange({ ...value, [subField.name]: val });
              }}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
}

function ArrayFieldRenderer({
  field,
  value,
  path,
  errors,
  onChange,
}: {
  field: ResolvedField;
  value: unknown[];
  path: string;
  errors: Record<string, string>;
  onChange: (val: unknown) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const error = errors[path];

  function addItem(): void {
    const { arrayItem } = field;
    if (arrayItem == null) onChange([...value, {}]);
    else onChange([...value, arrayItem.kind === 'boolean' ? false : '']);
  }

  function removeItem(index: number): void {
    onChange(value.filter((_, i) => i !== index));
  }

  function updateItem(index: number, updated: unknown): void {
    const next = [...value];
    next[index] = updated;
    onChange(next);
  }

  return (
    <fieldset
      className="border border-input rounded-md p-3 space-y-3"
      aria-labelledby={`${fieldId(path)}-label`}
    >
      <Label id={`${fieldId(path)}-label`} className="leading-6">
        {field.name}
        {field.required && <span className="text-destructive ml-0.5">*</span>}
      </Label>
      {error != null && <FieldError>{error}</FieldError>}
      {field.description != null && (
        <p className="text-xs text-muted-foreground">{field.description}</p>
      )}
      {value.map((item, index) => (
        <div key={index} className="space-y-3 pl-4 border-l border-input relative">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">#{index + 1}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                removeItem(index);
              }}
            >
              <Trash2 className="h-3 w-3" />
              {t('commands.removeItem')}
            </Button>
          </div>
          {field.arrayItem != null ? (
            <FieldRenderer
              field={field.arrayItem}
              value={item}
              path={`${path}.${String(index)}`}
              errors={errors}
              onChange={(val) => {
                updateItem(index, val);
              }}
            />
          ) : field.arrayItemFields != null && field.arrayItemFields.length > 0 ? (
            field.arrayItemFields.map((subField) => (
              <FieldRenderer
                key={subField.name}
                field={subField}
                value={asRecord(item)[subField.name]}
                path={`${path}.${String(index)}.${subField.name}`}
                errors={errors}
                onChange={(val) => {
                  updateItem(index, {
                    ...asRecord(item),
                    [subField.name]: val,
                  });
                }}
              />
            ))
          ) : (
            <Input
              value={asString(item)}
              onChange={(e) => {
                updateItem(index, e.target.value);
              }}
            />
          )}
        </div>
      ))}
      <CreateButton
        access="local"
        label={t('commands.addItem')}
        variant="outline"
        size="sm"
        onClick={addItem}
      />
    </fieldset>
  );
}
