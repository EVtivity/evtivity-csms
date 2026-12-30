// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { permissionCatalog } from '@evtivity/lib/permissions';

const { getMock, postMock, putMock, editorValues } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  editorValues: [] as string[][],
}));

// Access to every site (useHasAllSiteAccess), set per test.
const siteAccess = vi.hoisted(() => ({ all: true }));
// The rights of the signed-in user; every right unless a test sets fewer.
const own = vi.hoisted(() => ({ permissions: null as string[] | null }));
vi.mock('@/lib/auth', async () => {
  const { permissionCatalog } = await import('@evtivity/lib/permissions');
  return {
    useHasAllSiteAccess: () => siteAccess.all,
    useAuth: (select: (s: Record<string, unknown>) => unknown) =>
      select({
        permissions: own.permissions ?? permissionCatalog.all(),
        hasAllSiteAccess: true,
        accessScope: 'sites',
        fleetIds: [],
      }),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, post: postMock, put: putMock },
  getApiErrorFieldDetails: () => ({}),
}));

vi.mock('@/components/PermissionEditor', () => ({
  PermissionEditor: ({
    value,
    onChange,
  }: {
    value: string[];
    onChange: (next: string[]) => void;
  }) => {
    editorValues.push(value);
    return (
      <button
        type="button"
        onClick={() => {
          onChange(['sites:read']);
        }}
      >
        pick-sites-only
      </button>
    );
  },
}));

// The proof field: a stand-in that reports a password proof when its button is pressed.
vi.mock('@/components/FactorProofField', () => ({
  FactorProofField: ({ onChange }: { onChange: (p: unknown) => void }) => (
    <button
      type="button"
      onClick={() => {
        onChange({ kind: 'password', password: 'secret' });
      }}
    >
      give-proof
    </button>
  ),
  proofRejection: () => ({ code: null }),
}));

import { UserCreate } from '../UserCreate';

const ROLES = [
  { id: 'rol_admin', name: 'admin' },
  { id: 'rol_operator', name: 'operator' },
  { id: 'rol_viewer', name: 'viewer' },
  { id: 'rol_finance', name: 'finance_manager' },
];

function renderCreate(proofKinds: string[] = []): QueryClient {
  getMock.mockImplementation((path: string) =>
    Promise.resolve(
      path === '/v1/roles'
        ? ROLES
        : path === '/v1/users/me/mfa'
          ? { factorProofKinds: proofKinds, mfaMethod: null }
          : { data: [] },
    ),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <UserCreate />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

async function selectRole(roleId: string): Promise<string[]> {
  await screen.findByRole('option', { name: 'users.roleNames.viewer' });
  fireEvent.change(screen.getByLabelText('users.role'), { target: { value: roleId } });
  let last: string[] = [];
  await waitFor(() => {
    last = editorValues.at(-1) ?? [];
    expect(last.length).toBeGreaterThan(0);
  });
  return last;
}

describe('UserCreate role defaults', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
    editorValues.length = 0;
  });

  it.each(['admin', 'operator', 'viewer'])(
    'starts a new %s with the server defaults of the role',
    async (role) => {
      renderCreate();
      const value = await selectRole(`rol_${role}`);
      expect(value).toEqual(permissionCatalog.defaultsFor(role));
    },
  );

  it('does not give an operator write access to conformance, reports, logs, sustainability or audit', async () => {
    renderCreate();
    const value = await selectRole('rol_operator');
    for (const p of [
      'conformance:write',
      'reports:write',
      'logs:write',
      'sustainability:write',
      'audit:write',
    ]) {
      expect(value).not.toContain(p);
    }
    expect(value.some((p) => p.startsWith('settings.'))).toBe(false);
  });

  it('does not fetch /v1/permissions to build the defaults', async () => {
    renderCreate();
    await selectRole('rol_viewer');
    expect(getMock).not.toHaveBeenCalledWith('/v1/permissions');
  });

  it('puts the site choice back when the Finance Manager role is left again', async () => {
    renderCreate();
    await selectRole('rol_viewer');
    const access = (): string =>
      screen.getByLabelText<HTMLSelectElement>('users.access.label').value;
    expect(access()).toBe('sites');
    await selectRole('rol_finance');
    expect(access()).toBe('all');
    await selectRole('rol_viewer');
    expect(access()).toBe('sites');

    fireEvent.change(screen.getByLabelText('users.access.label'), { target: { value: 'all' } });
    await selectRole('rol_finance');
    await selectRole('rol_operator');
    expect(access()).toBe('all');
  });

  it('refuses a malformed email address, and trims what it sends', async () => {
    postMock.mockResolvedValue({ id: 'usr_9' });
    renderCreate();
    await selectRole('rol_viewer');
    fireEvent.change(screen.getByLabelText('users.access.label'), { target: { value: 'all' } });
    const email = screen.getByLabelText('common.email');
    fireEvent.change(email, { target: { value: 'nobody' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
    expect(await screen.findByText('validation.email')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(email, { target: { value: ' a@b.example ' } });
    fireEvent.change(screen.getByLabelText('users.firstName'), { target: { value: ' Ana ' } });
    fireEvent.change(screen.getByLabelText('users.lastName'), { target: { value: ' Li ' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/users',
        expect.objectContaining({ email: 'a@b.example', firstName: 'Ana', lastName: 'Li' }),
      );
    });
    postMock.mockReset();
  });

  it('shows the all-site toggle to an all-site user only', async () => {
    siteAccess.all = true;
    renderCreate();
    await screen.findByRole('option', { name: 'users.roleNames.viewer' });
    // Access waits for the role.
    expect(screen.queryByText('users.allSites')).toBeNull();
    fireEvent.change(screen.getByLabelText('users.role'), { target: { value: 'rol_viewer' } });
    expect(await screen.findByText('users.allSites')).toBeTruthy();
    cleanup();

    siteAccess.all = false;
    renderCreate();
    await screen.findByRole('option', { name: 'users.roleNames.viewer' });
    fireEvent.change(screen.getByLabelText('users.role'), { target: { value: 'rol_viewer' } });
    await screen.findByText('users.access.sites');
    expect(screen.queryByText('users.allSites')).toBeNull();
    siteAccess.all = true;
  });
});

describe('UserCreate fresh proof', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
    postMock.mockReset();
    putMock.mockReset();
    editorValues.length = 0;
  });

  function fill(): void {
    fireEvent.change(screen.getByLabelText('common.email'), { target: { value: 'a@b.example' } });
    fireEvent.change(screen.getByLabelText('users.firstName'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('users.lastName'), { target: { value: 'B' } });
    fireEvent.change(screen.getByLabelText('users.access.label'), { target: { value: 'all' } });
  }

  it('sends an admin with its permissions and the proof in one request', async () => {
    postMock.mockResolvedValue({ id: 'usr_1' });
    renderCreate(['password']);
    await selectRole('rol_admin');
    fill();
    const create = screen.getByRole('button', { name: 'common.create' });
    fireEvent.click(create);
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText('give-proof'));
    fireEvent.click(create);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
    const body = postMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body['permissions']).toEqual(permissionCatalog.defaultsFor('admin'));
    expect(body['proof']).toEqual({ kind: 'password', password: 'secret' });
    expect(putMock).not.toHaveBeenCalled();
  });

  it('says at the role that it has rights the signed-in user lacks, and sends nothing', async () => {
    own.permissions = [...permissionCatalog.defaultsFor('viewer'), 'users:write'];
    try {
      renderCreate(['password']);
      await selectRole('rol_admin');
      expect(await screen.findByText('users.roleExceedsOwn')).toBeTruthy();
      fill();
      fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
      expect(postMock).not.toHaveBeenCalled();
      await selectRole('rol_viewer');
      await waitFor(() => {
        expect(screen.queryByText('users.roleExceedsOwn')).toBeNull();
      });
    } finally {
      own.permissions = null;
    }
  });

  it('asks no proof for a viewer', async () => {
    postMock.mockResolvedValue({ id: 'usr_2' });
    renderCreate(['password']);
    await selectRole('rol_viewer');
    fill();
    expect(screen.queryByText('give-proof')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
    expect((postMock.mock.calls[0]?.[1] as Record<string, unknown>)['proof']).toBeUndefined();
  });
});

describe('UserCreate while the roles are read again', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
    editorValues.length = 0;
  });

  it('keeps the permissions the user picked', async () => {
    const client = renderCreate();
    await selectRole('rol_operator');
    fireEvent.click(screen.getByRole('button', { name: 'pick-sites-only' }));
    expect(editorValues.at(-1)).toEqual(['sites:read']);
    // Fleets was switched on meanwhile: the list of roles differs.
    getMock.mockResolvedValue([...ROLES, { id: 'rol_fleet', name: 'fleet_manager' }]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['roles'] });
      // The query tells the page in a timer of its own, set before this one.
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(client.getQueryData<unknown[]>(['roles'])).toHaveLength(ROLES.length + 1);
    expect(editorValues.at(-1)).toEqual(['sites:read']);
  });
});
