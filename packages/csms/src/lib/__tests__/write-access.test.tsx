// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { writeAllowed } from '@/lib/write-access';
import { CreateButton } from '@/components/create-button';
import { SaveButton } from '@/components/save-button';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { EditButton } from '@/components/edit-button';

const viewer = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { permissions: string[] }) => unknown) => select(viewer),
}));

function signIn(permissions: string[]): void {
  viewer.permissions = permissions;
}

afterEach(() => {
  cleanup();
  signIn([]);
});

describe('writeAllowed', () => {
  it('needs every listed permission, write covering read', () => {
    expect(writeAllowed(['stations:write'], 'stations:write')).toBe(true);
    expect(writeAllowed(['stations:read'], 'stations:write')).toBe(false);
    expect(writeAllowed(['stations:write'], 'stations:read')).toBe(true);
    expect(writeAllowed(['sites:write'], ['sites:write', 'payments:write'])).toBe(false);
    expect(writeAllowed(['sites:write', 'payments:write'], ['sites:write', 'payments:write'])).toBe(
      true,
    );
  });

  it('takes a caller check as given and allows own-account and local controls', () => {
    expect(writeAllowed(['stations:write'], false)).toBe(false);
    expect(writeAllowed([], true)).toBe(true);
    expect(writeAllowed([], 'self')).toBe(true);
    expect(writeAllowed([], 'local')).toBe(true);
  });
});

describe('shared write buttons', () => {
  function renderAll(): void {
    render(
      <form>
        <CreateButton access="stations:write" label="Create EVSE" />
        <EditButton access="stations:write" label="Edit" onClick={() => undefined} />
        <RemoveIconButton access="stations:write" title="Delete" onClick={() => undefined} />
        <SaveButton access={['sites:write', 'payments:write']} isPending={false} />
      </form>,
    );
  }

  it('render nothing for a read-only viewer', () => {
    signIn(['stations:read', 'sites:read', 'payments:read']);
    renderAll();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('render for a viewer with the write permission', () => {
    signIn(['stations:write', 'sites:write', 'payments:write']);
    renderAll();
    expect(screen.getByRole('button', { name: 'Create EVSE' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();
  });

  it('hide a button whose list misses one permission', () => {
    signIn(['stations:write', 'sites:write']);
    renderAll();
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Create EVSE' })).toBeTruthy();
  });

  it('follow a caller check and show own-account controls to anyone', () => {
    signIn([]);
    render(
      <>
        <CreateButton access={false} label="Hidden" />
        <CreateButton access="self" label="Add Passkey" />
      </>,
    );
    expect(screen.queryByRole('button', { name: 'Hidden' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add Passkey' })).toBeTruthy();
  });
});
