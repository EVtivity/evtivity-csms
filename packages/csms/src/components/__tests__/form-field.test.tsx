// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { FieldError, FieldHint, SaveError } from '../ui/field-error';
import { FormField } from '../ui/form-field';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Textarea } from '../ui/textarea';
import { PasswordInput } from '../ui/password-input';
import { ApiError } from '@/lib/api';

describe('field errors and field rows', () => {
  afterEach(cleanup);

  it('FieldError is a plain destructive line with an id and no live role', () => {
    render(
      <FieldError id="name-error" align="center">
        Required
      </FieldError>,
    );
    const line = screen.getByText('Required');
    expect(line.tagName).toBe('P');
    expect(line.id).toBe('name-error');
    expect(line.className).toContain('text-sm');
    expect(line.className).toContain('text-destructive');
    expect(line.className).toContain('text-center');
    expect(line.getAttribute('role')).toBeNull();
  });

  it('FieldHint is a muted help line that turns destructive while invalid', () => {
    const { rerender } = render(<FieldHint data-testid="hint">Between 1 and 9</FieldHint>);
    expect(screen.getByTestId('hint').className).toContain('text-muted-foreground');
    rerender(
      <FieldHint data-testid="hint" invalid>
        Between 1 and 9
      </FieldHint>,
    );
    expect(screen.getByTestId('hint').className).toContain('text-destructive');
    expect(screen.getByTestId('hint').className).toContain('text-xs');
  });

  it('SaveError is an alert with the request error message, or its children', () => {
    const { rerender } = render(<SaveError error={new ApiError(500, {})} />);
    expect(screen.getByRole('alert').textContent).toBe('errors.unknown');
    rerender(<SaveError>Save failed</SaveError>);
    expect(screen.getByRole('alert').textContent).toBe('Save failed');
    rerender(<SaveError error={null} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('SaveError goes with the next submit of its form and comes back with a new error', () => {
    const form = (error: unknown): React.JSX.Element => (
      <form
        aria-label="Edit"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <SaveError error={error} />
      </form>
    );
    const { rerender } = render(form(new ApiError(500, {})));
    expect(screen.getByRole('alert')).toBeDefined();
    fireEvent.submit(screen.getByRole('form'));
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(form(new ApiError(500, {})));
    expect(screen.getByRole('alert')).toBeDefined();
  });

  it('FormField names the help and error in the control and marks it invalid', () => {
    const { rerender } = render(
      <FormField id="name" label="Name" help="Your full name" required>
        <Input id="name" aria-describedby="extra" />
      </FormField>,
    );
    const input = screen.getByLabelText(/Name/);
    expect(input.getAttribute('aria-describedby')).toBe('extra name-help');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.className).not.toContain('border-destructive');
    expect(screen.getByText('*').getAttribute('aria-hidden')).toBe('true');

    rerender(
      <FormField id="name" label="Name" help="Your full name" error="Required">
        <Input id="name" />
      </FormField>,
    );
    expect(input.getAttribute('aria-describedby')).toBe('name-error name-help');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.className).toContain('border-destructive');
    expect(screen.getByText('Required').id).toBe('name-error');
  });

  it('FormField shows no error for a falsy value and stacks compact rows', () => {
    const { container } = render(
      <FormField id="x" label="X" error={false} compact className="sm:col-span-2">
        <Input id="x" />
      </FormField>,
    );
    expect(container.firstElementChild?.className).toBe('space-y-1 sm:col-span-2');
    expect(screen.getByLabelText('X').getAttribute('aria-invalid')).toBeNull();
  });

  it('FormField as a group names and describes the group and keeps its children', () => {
    render(
      <FormField id="logo" label="Logo" help="PNG or SVG" error="Too large" as="group">
        <button type="button">Upload</button>
      </FormField>,
    );
    const group = screen.getByRole('group', { name: 'Logo' });
    expect(group.getAttribute('aria-describedby')).toBe('logo-error logo-help');
    expect(screen.getByText('Too large').id).toBe('logo-error');
    expect(screen.getByRole('button', { name: 'Upload' })).toBeTruthy();
  });

  it('FormField custom names the control inside other content and leaves its props', () => {
    render(
      <FormField id="url" label="URL" help="The public address" error="Not https" as="custom">
        <div>
          <Input id="url" />
          <button type="button">Create</button>
        </div>
      </FormField>,
    );
    const input = screen.getByLabelText('URL');
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByText('Not https').id).toBe('url-error');
    expect(screen.getByText('The public address').id).toBe('url-help');
  });

  it('FormField shows the help tip beside the label, outside the control name', () => {
    render(
      <FormField id="limit" label="Limit" tip="The most the site may draw">
        <Input id="limit" />
      </FormField>,
    );
    expect(screen.getByLabelText('Limit').tagName).toBe('INPUT');
    expect(screen.getByRole('img', { name: 'The most the site may draw' })).toBeTruthy();
  });

  it('the controls take invalid', () => {
    render(
      <>
        <Input aria-label="i" invalid />
        <Select aria-label="s" invalid />
        <Textarea aria-label="t" invalid />
        <PasswordInput aria-label="p" invalid />
      </>,
    );
    for (const name of ['i', 's', 't', 'p']) {
      const control = screen.getByLabelText(name);
      expect(control.getAttribute('aria-invalid')).toBe('true');
      expect(control.className).toContain('border-destructive');
    }
  });
});
