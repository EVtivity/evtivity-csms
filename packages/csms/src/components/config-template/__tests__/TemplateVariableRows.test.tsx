// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
// The write buttons read the viewer's permissions: this viewer holds them all.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { ApiError } from '@/lib/api';
import {
  TemplateVariableRows,
  duplicateVariableIndexes,
  isBootOwnedRefusal,
  templateVariablesForSave,
  tooLongVariableFields,
} from '../TemplateVariableRows';
import type { TemplateVariable } from '../TemplateVariableRows';

afterEach(() => {
  cleanup();
});

describe('template variable helpers', () => {
  it('treats the variable instance as part of the identity on 2.1 only', () => {
    const rows: TemplateVariable[] = [
      {
        component: 'OCPPCommCtrlr',
        variable: 'MessageTimeout',
        variableInstance: 'Default',
        value: '30',
      },
      { component: 'OCPPCommCtrlr', variable: 'MessageTimeout', value: '30' },
      {
        component: 'OCPPCommCtrlr',
        variable: 'MessageTimeout',
        variableInstance: ' Default ',
        value: '60',
      },
    ];
    expect([...duplicateVariableIndexes(rows, '2.1')]).toEqual([2]);
    expect([...duplicateVariableIndexes(rows, '1.6')]).toEqual([1, 2]);
  });

  it('sends an instance only on 2.1 templates and only when set', () => {
    const rows: TemplateVariable[] = [
      {
        component: 'OCPPCommCtrlr',
        variable: 'MessageAttempts',
        variableInstance: ' TransactionEvent ',
        value: '3',
      },
      {
        component: 'OCPPCommCtrlr',
        variable: 'WebSocketPingInterval',
        variableInstance: '',
        value: '300',
      },
      { component: '', variable: '', value: '' },
    ];
    expect(templateVariablesForSave(rows, '2.1')).toEqual([
      {
        component: 'OCPPCommCtrlr',
        variable: 'MessageAttempts',
        variableInstance: 'TransactionEvent',
        value: '3',
      },
      { component: 'OCPPCommCtrlr', variable: 'WebSocketPingInterval', value: '300' },
    ]);
    expect(
      templateVariablesForSave(
        [{ component: '', variable: 'WebSocketPingInterval', variableInstance: 'x', value: '240' }],
        '1.6',
      ),
    ).toEqual([{ component: '', variable: 'WebSocketPingInterval', value: '240' }]);
  });

  it('recognizes the boot-owned refusal by code', () => {
    const refused = new ApiError(400, {
      error: 'x',
      code: 'DATA_PLAN_SETTING_IN_TEMPLATE',
      details: { variables: ['HeartbeatInterval'] },
    });
    expect(isBootOwnedRefusal(refused)).toBe(true);
    expect(isBootOwnedRefusal(new ApiError(400, { code: 'VALIDATION_ERROR' }))).toBe(false);
    expect(isBootOwnedRefusal(new Error('x'))).toBe(false);
  });
});

describe('TemplateVariableRows', () => {
  it('shows the variable instance field on 2.1 rows and not on 1.6 rows', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <TemplateVariableRows
        ocppVersion="2.1"
        variables={[{ component: 'OCPPCommCtrlr', variable: 'MessageTimeout', value: '30' }]}
        onChange={onChange}
        bootOwnedRefused={false}
        showErrors={false}
      />,
    );
    fireEvent.change(screen.getByLabelText('configTemplates.variableInstance'), {
      target: { value: 'Default' },
    });
    expect(onChange).toHaveBeenCalledWith([
      {
        component: 'OCPPCommCtrlr',
        variable: 'MessageTimeout',
        variableInstance: 'Default',
        value: '30',
      },
    ]);
    rerender(
      <TemplateVariableRows
        ocppVersion="1.6"
        variables={[{ component: '', variable: 'WebSocketPingInterval', value: '300' }]}
        onChange={onChange}
        bootOwnedRefused={false}
        showErrors={false}
      />,
    );
    expect(screen.queryByLabelText('configTemplates.variableInstance')).toBeNull();
  });

  it('names an unfinished row after a save attempt, and never an empty value', () => {
    const props = { onChange: vi.fn(), bootOwnedRefused: false };
    const rows = [
      { component: 'OCPPCommCtrlr', variable: '', value: '30' },
      { component: 'OCPPCommCtrlr', variable: 'MessageTimeout', value: '' },
    ];
    const { rerender } = render(
      <TemplateVariableRows {...props} ocppVersion="2.1" variables={rows} showErrors={false} />,
    );
    expect(screen.queryByText('configTemplates.unfinishedVariable')).toBeNull();
    rerender(<TemplateVariableRows {...props} ocppVersion="2.1" variables={rows} showErrors />);
    const first = within(screen.getByTestId('template-variable-row-0'));
    const second = within(screen.getByTestId('template-variable-row-1'));
    expect(first.getByText('configTemplates.unfinishedVariable')).toBeTruthy();
    expect(second.queryByText('configTemplates.unfinishedVariable')).toBeNull();
    // A 1.6 row has no component.
    rerender(
      <TemplateVariableRows
        {...props}
        ocppVersion="1.6"
        variables={[
          { component: '', variable: 'WebSocketPingInterval', value: '300' },
          { component: '', variable: '', value: '5' },
        ]}
        showErrors
      />,
    );
    expect(screen.getAllByText('configTemplates.unfinishedKey')).toHaveLength(1);
  });

  it('marks a boot-owned row, in red after a refusal', () => {
    const props = {
      ocppVersion: '1.6' as const,
      variables: [{ component: '', variable: 'HeartbeatInterval', value: '300' }],
      onChange: vi.fn(),
      showErrors: false,
    };
    const { rerender } = render(<TemplateVariableRows {...props} bootOwnedRefused={false} />);
    const note = screen.getByText(/dataPlan\.fromDataPlan:/);
    expect(note.className).toContain('text-muted-foreground');
    rerender(<TemplateVariableRows {...props} bootOwnedRefused />);
    expect(screen.getByText(/dataPlan\.fromDataPlan:/).className).toContain('text-destructive');
  });
});

describe('after a save attempt', () => {
  const show = (variables: TemplateVariable[]): React.JSX.Element => (
    <TemplateVariableRows
      ocppVersion="2.1"
      variables={variables}
      onChange={vi.fn()}
      bootOwnedRefused={false}
      showErrors
    />
  );
  const row = { component: 'OCPPCommCtrlr', variable: 'OfflineThreshold', value: '75' };

  it('names the field that is too long in its row', () => {
    render(show([row, { ...row, variableInstance: 'x'.repeat(51), value: 'y'.repeat(2501) }]));
    expect(screen.getAllByText(/validation\.maxLength/)).toHaveLength(2);
    const second = within(screen.getByTestId('template-variable-row-1'));
    expect(second.getByText('configTemplates.variableInstance: validation.maxLength')).toBeTruthy();
    expect(second.getByText('common.value: validation.maxLength')).toBeTruthy();
  });

  it('takes the longest texts', () => {
    const longest = {
      component: 'c'.repeat(100),
      variable: 'v'.repeat(100),
      variableInstance: ` ${'i'.repeat(50)} `,
      value: 'w'.repeat(2500),
    };
    expect(tooLongVariableFields(longest)).toEqual([]);
  });

  it('says that two rows set the same variable only while they do', () => {
    const { rerender } = render(show([row, row]));
    expect(screen.getByText('configTemplates.duplicateVariable')).toBeTruthy();
    rerender(show([row, { ...row, variableInstance: 'One' }]));
    expect(screen.queryByText('configTemplates.duplicateVariable')).toBeNull();
  });
});
