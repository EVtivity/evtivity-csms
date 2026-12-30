// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      key === 'errors.TRANSFORMER_FEEDS_PANEL'
        ? `feeds ${(values?.replace as { panels: string } | undefined)?.panels ?? ''}`
        : values == null || Object.keys(values).length === 0
          ? key
          : `${key} ${JSON.stringify(values)}`,
  }),
}));

import { ApiError } from '@/lib/api';
import { useFormErrors } from '../use-form-errors';

const refusal = (details: Record<string, string>): ApiError =>
  new ApiError(400, { error: 'Validation error', code: 'VALIDATION_ERROR', details });

interface Props {
  error: unknown;
  submittedAt: number;
  client?: Record<string, string>;
  values: Record<string, unknown>;
}
const start = (initialProps: Props) =>
  renderHook(
    ({ error, submittedAt, client, values }: Props) =>
      useFormErrors({ error, submittedAt }, client ?? {}, values),
    { initialProps },
  );

describe('useFormErrors', () => {
  it('shows a refusal in the words of the form until its field changes', () => {
    const error = refusal({ email: 'must match format "email"' });
    const form = start({ error: null, submittedAt: 0, values: { email: 'a@', name: 'A' } });
    expect(form.result.current).toEqual({ errors: {}, saveError: null });
    form.rerender({ error, submittedAt: 5, values: { email: 'a@', name: 'A' } });
    expect(form.result.current.errors).toEqual({ email: 'validation.email' });
    expect(form.result.current.saveError).toBe(error);
    // Another field says nothing about the refused one.
    form.rerender({ error, submittedAt: 5, values: { email: 'a@', name: 'B' } });
    expect(form.result.current.errors).toEqual({ email: 'validation.email' });
    form.rerender({ error, submittedAt: 5, values: { email: 'a@b.de', name: 'B' } });
    expect(form.result.current).toEqual({ errors: {}, saveError: null });
  });

  it('ties a refusal to the value that was sent, not to one typed while it was on its way', () => {
    const form = start({ error: null, submittedAt: 0, values: { email: 'a@' } });
    form.rerender({ error: null, submittedAt: 5, values: { email: 'a@' } });
    form.rerender({ error: null, submittedAt: 5, values: { email: 'a@b.de' } });
    form.rerender({
      error: refusal({ email: 'must match format "email"' }),
      submittedAt: 5,
      values: { email: 'a@b.de' },
    });
    expect(form.result.current.errors).toEqual({});
  });

  it('lets the own check of the form win at a field', () => {
    const error = refusal({ email: 'must match format "email"' });
    const form = start({
      error,
      submittedAt: 5,
      client: { email: 'validation.required' },
      values: { email: '' },
    });
    expect(form.result.current.errors).toEqual({ email: 'validation.required' });
  });

  it('marks the field of a nested refusal and keeps an unknown one until any change', () => {
    const error = refusal({
      'schedulePeriods/0/limit': 'must be >= 0',
      secret: 'must NOT have more than 5 characters',
    });
    const form = start({ error, submittedAt: 5, values: { schedulePeriods: [{ limit: -1 }] } });
    expect(form.result.current.errors).toEqual({
      schedulePeriods: 'validation.min {"min":0}',
      secret: 'validation.maxLength {"max":5}',
    });
    form.rerender({ error, submittedAt: 5, values: { schedulePeriods: [{ limit: 1 }] } });
    expect(form.result.current).toEqual({ errors: {}, saveError: null });
  });

  it('keeps an error that names no field', () => {
    const error = new ApiError(409, { error: 'Taken', code: 'NAME_TAKEN' });
    const form = start({ error, submittedAt: 5, values: { name: 'A' } });
    form.rerender({ error, submittedAt: 5, values: { name: 'B' } });
    expect(form.result.current).toEqual({ errors: {}, saveError: error });
  });

  it('gives the text of a refusal with its own code at the field it names', () => {
    const error = new ApiError(400, {
      error: 'An unrated transformer cannot feed a panel (it feeds Main)',
      code: 'TRANSFORMER_FEEDS_PANEL',
      field: 'ratedKva',
      details: { panels: 'Main' },
    });
    const form = start({ error, submittedAt: 5, values: { ratedKva: null, kind: 'service' } });
    expect(form.result.current.errors).toEqual({
      ratedKva: 'feeds Main',
    });
    form.rerender({ error, submittedAt: 5, values: { ratedKva: 75, kind: 'service' } });
    expect(form.result.current).toEqual({ errors: {}, saveError: null });
  });

  it('shows the own text of the form for a code at its field, and nothing beside the buttons', () => {
    const error = new ApiError(404, { error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' });
    const own = (values: Record<string, unknown>) =>
      renderHook(
        (current: Record<string, unknown>) =>
          useFormErrors({ error, submittedAt: 5 }, {}, current, {
            TEMPLATE_NOT_FOUND: ['targetFilter', 'choose a site'],
          }),
        { initialProps: values },
      );
    const form = own({ targetFilter: {}, name: 'A' });
    expect(form.result.current).toEqual({
      errors: { targetFilter: 'choose a site' },
      saveError: null,
    });
    form.rerender({ targetFilter: { siteId: 'sit_1' }, name: 'A' });
    expect(form.result.current).toEqual({ errors: {}, saveError: null });
  });
});
