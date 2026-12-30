// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The keyboard focus of the shared search fields: it stays in the field after a pick and after a
// clear, and the list closes when it leaves (found on New Reservation with the keyboard alone).

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { get: vi.fn() };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, vars?: { name?: string }) =>
      vars?.name == null ? key : `${key} ${vars.name}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get },
}));

import { SiteCombobox } from '../site-combobox';
import { SiteMultiPicker } from '../site-multi-picker';
import { Combobox } from '../ui/combobox';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });
Element.prototype.scrollIntoView = vi.fn();

const SITES = [
  { id: 'sit_1', name: 'North' },
  { id: 'sit_2', name: 'South' },
];

function wrap(node: React.ReactNode): void {
  h.get.mockImplementation((url: string) => {
    const one = SITES.find((s) => url.endsWith(`/${s.id}`));
    return Promise.resolve(one ?? { data: SITES, total: SITES.length });
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

function Single(): React.JSX.Element {
  const [value, setValue] = useState('');
  return (
    <>
      <a href="/">Logo</a>
      <SiteCombobox aria-label="Site" value={value} onChange={setValue} />
      <button type="button">Next</button>
    </>
  );
}

function Multi(): React.JSX.Element {
  const [ids, setIds] = useState<string[]>([]);
  return <SiteMultiPicker idPrefix="user" siteIds={ids} onSiteIdsChange={setIds} />;
}

function InDialog({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <Dialog open onOpenChange={vi.fn()}>
      <DialogContent>
        <DialogTitle>Assign</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

const field = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('Site');
const next = (): HTMLElement => screen.getByRole('button', { name: 'Next' });
const clearButton = (): HTMLElement => screen.getByRole('button', { name: 'common.clear' });

afterEach(() => {
  cleanup();
  h.get.mockReset();
});

describe('a single-pick search field', () => {
  it('keeps the focus after a pick with Enter, and Tab goes on from there', async () => {
    const user = userEvent.setup();
    wrap(<Single />);
    await user.click(field());
    await screen.findByRole('option', { name: 'South' });
    await user.keyboard('{ArrowDown}{ArrowDown}');
    const option = screen.getByRole('option', { name: 'South' });
    expect(field().getAttribute('aria-expanded')).toBe('true');
    expect(field().getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(field().getAttribute('aria-activedescendant')).toBe(option.id);

    await user.keyboard('{Enter}');
    expect(field().value).toBe('South');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('listbox')).toBeNull();
    // The picked value is a plain read-only field, not a combobox.
    expect(field().readOnly).toBe(true);
    expect(screen.queryByRole('combobox')).toBeNull();

    await user.tab();
    expect(document.activeElement).toBe(clearButton());
    await user.tab();
    expect(document.activeElement).toBe(next());
  });

  it('keeps the focus after a pick with a click', async () => {
    const user = userEvent.setup();
    wrap(<Single />);
    await user.click(field());
    await user.click(await screen.findByRole('option', { name: 'North' }));
    expect(field().value).toBe('North');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('puts the focus back into the field on Clear, with the list closed', async () => {
    const user = userEvent.setup();
    wrap(<Single />);
    await user.click(field());
    await user.click(await screen.findByRole('option', { name: 'North' }));
    await user.tab();
    await user.keyboard('{Enter}');
    expect(field().readOnly).toBe(false);
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('listbox')).toBeNull();
    // The field searches again at once.
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('closes the list when the focus leaves', async () => {
    const user = userEvent.setup();
    wrap(<Single />);
    await user.click(field());
    await screen.findByRole('listbox');
    await user.tab();
    expect(document.activeElement).toBe(next());
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes on Escape with the focus kept, and a click opens it again', async () => {
    const user = userEvent.setup();
    wrap(<Single />);
    await user.click(field());
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(field());
    await user.click(field());
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('stays open while the list itself is pressed (its scrollbar)', async () => {
    const user = userEvent.setup();
    wrap(<Single />);
    await user.click(field());
    await user.pointer({ keys: '[MouseLeft]', target: await screen.findByRole('listbox') });
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(document.activeElement).toBe(field());
  });

  it('keeps the focus inside a dialog', async () => {
    const user = userEvent.setup();
    wrap(
      <InDialog>
        <Single />
      </InDialog>,
    );
    await user.click(field());
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(document.activeElement).toBe(field());
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    await user.click(clearButton());
    expect(document.activeElement).toBe(field());
  });
});

describe('a multi-pick search field', () => {
  it('keeps the focus in the search after each pick and beside a removed pick', async () => {
    const user = userEvent.setup();
    wrap(
      <InDialog>
        <Multi />
      </InDialog>,
    );
    const search = screen.getByRole('combobox');
    await user.click(search);
    await screen.findByRole('option', { name: 'North' });
    await user.keyboard('{ArrowDown}{Enter}');
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(document.activeElement).toBe(search);

    await user.click(screen.getByRole('button', { name: 'sites.picker.removeSite North' }));
    const south = screen.getByRole('button', { name: 'sites.picker.removeSite South' });
    expect(document.activeElement).toBe(south);
    await user.click(south);
    expect(document.activeElement).toBe(search);
  });
});

function Make(): React.JSX.Element {
  const [value, setValue] = useState('');
  return (
    <>
      <Combobox aria-label="Make" value={value} onChange={setValue} options={['Audi', 'BMW']} />
      <button type="button">Next</button>
    </>
  );
}

describe('the suggestion Combobox', () => {
  it('follows the combobox pattern and keeps the focus after a pick', async () => {
    const user = userEvent.setup();
    render(<Make />);
    const input = screen.getByRole<HTMLInputElement>('combobox', { name: 'Make' });
    await user.click(input);
    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(input.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'Audi' }).id,
    );
    await user.keyboard('{Enter}');
    expect(input.value).toBe('Audi');
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the list at once when the focus leaves', async () => {
    const user = userEvent.setup();
    render(<Make />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens and closes with its arrow button, the focus in the field', async () => {
    const user = userEvent.setup();
    render(<Make />);
    const toggle = screen.getByRole('button', { name: 'common.toggleSuggestions' });
    await user.click(toggle);
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await user.click(toggle);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('is not expanded without a matching suggestion', async () => {
    const user = userEvent.setup();
    render(<Make />);
    const input = screen.getByRole('combobox');
    await user.type(input, 'zzz');
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });
});
