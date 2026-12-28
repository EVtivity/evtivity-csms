// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A new message reads the case again: the picks beside the thread stay until they are saved, and
// a save sends only what this agent picked.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { patchMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { patchMock: vi.fn() };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: vi.fn(), patch: patchMock, delete: vi.fn() } };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { CaseInfoSidebar } from '../CaseInfoSidebar';

useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const CASE = {
  id: 'cas_1',
  status: 'open',
  priority: 'medium',
  category: 'general_inquiry',
  assignedTo: null,
  assignedToName: null,
  messages: [],
  attachments: [],
};

function show(): (next: Partial<typeof CASE>) => void {
  const client = new QueryClient();
  const tree = (next: Partial<typeof CASE>): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <CaseInfoSidebar caseDetail={{ ...CASE, ...next }} />
    </QueryClientProvider>
  );
  const view = render(tree({}));
  return (next) => {
    view.rerender(tree(next));
  };
}
const field = (label: string): HTMLSelectElement => screen.getByLabelText(label);
const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /save/i }));
};

afterEach(() => {
  cleanup();
  patchMock.mockReset();
});

describe('CaseInfoSidebar while the case is read again', () => {
  it('keeps a pick, follows the other fields, and saves the pick alone', async () => {
    patchMock.mockResolvedValue({});
    const update = show();
    fireEvent.change(field('supportCases.priority'), { target: { value: 'high' } });
    update({ messages: [] });
    update({ status: 'in_progress' });
    expect(field('supportCases.priority').value).toBe('high');
    expect(field('common.status').value).toBe('in_progress');
    save();
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/support-cases/cas_1', { priority: 'high' });
    });
  });

  it('follows the case again once the pick is stored', () => {
    const update = show();
    fireEvent.change(field('supportCases.priority'), { target: { value: 'high' } });
    update({ priority: 'high' });
    update({ priority: 'low' });
    expect(field('supportCases.priority').value).toBe('low');
    save();
    expect(patchMock).not.toHaveBeenCalled();
  });
});
