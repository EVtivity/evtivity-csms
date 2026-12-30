// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { USER_ACCESS_SCOPES } from '@evtivity/lib/user-access-scope';
import { AccountAvatar, type AvatarData } from '@/components/AccountAvatar';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { CreateButton } from '@/components/create-button';
import { SearchInput } from '@/components/search-input';
import { ListFilterBar } from '@/components/FilterBar';
import { CancelButton } from '@/components/cancel-button';
import { FormField } from '@/components/ui/form-field';
import { SaveError } from '@/components/ui/field-error';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { activeTexts } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { api } from '@/lib/api';
import { explainUserRefusal } from '@/lib/user-write';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { useMfaStatus } from '@/components/profile/mfa-status';
import { roleLabel } from '@/lib/role-label';
import { useToast } from '@/components/ui/toast';

interface User {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  roleId: string;
  hasAllSiteAccess: boolean;
  siteCount: number | null;
  /** `fleets` for a fleet user; `fleetCount` is then its fleet count. */
  accessScope?: 'sites' | 'fleets';
  fleetCount?: number | null;
  /** The names of a fleet user's fleets, by name. */
  fleetNames?: string[] | null;
  isActive: boolean;
  mustResetPassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  avatar?: AvatarData | null;
}

interface Role {
  id: string;
  name: string;
}

/**
 * The user never signed in with the invitation. A user whose password was reset, or who is
 * inactive, also has to set a password, but waits for no invitation.
 */
function invitePending(user: User): boolean {
  return user.isActive && user.mustResetPassword && user.lastLoginAt == null;
}

/** The sort keys of `GET /v1/users` (`userListSort` in the API). */
const USER_SORT_KEYS = ['name', 'email', 'role', 'status', 'lastLoginAt', 'createdAt'] as const;

/** A fleet user's fleets by name on one line, all of them in the title; the count without names. */
function FleetNamesCell({ user }: { user: User }): React.JSX.Element {
  const { t } = useTranslation();
  const names = user.fleetNames ?? [];
  if (names.length === 0) {
    return <>{t('users.access.fleetsCount', { count: user.fleetCount ?? 0 })}</>;
  }
  const text = names.join(', ');
  return (
    <span className="block truncate" title={text}>
      {text}
    </span>
  );
}

const FILTERS = {
  roleId: URL_IDS.role,
  status: ['active', 'inactive'],
  accessScope: USER_ACCESS_SCOPES,
} as const;

export function UsersPage(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const urlFilters = useUrlFilters(FILTERS);
  // A site-restricted user never sees a fleet user, so it gets no access filter.
  const showAccessFilter = useHasAllSiteAccess();
  // Resend Invite needs users:write, as the API.
  const canWriteUsers = useHasPermission('users:write');
  const { data: roles } = useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<Role[]>('/v1/roles'),
  });
  const listSort = useListSort(USER_SORT_KEYS, {
    ...activeTexts(t),
    role: Object.fromEntries((roles ?? []).map((role) => [role.id, roleLabel(role.name, t)])),
  });

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: users,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<User>(
    'users',
    '/v1/users',
    {
      roleId: urlFilters.values.roleId,
      status: urlFilters.values.status,
      accessScope: urlFilters.values.accessScope,
      ...listSort.params,
    },
    { search: listSearch },
  );

  // Resending the setup link of another account takes a fresh proof of the signed-in account.
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const { toast } = useToast();
  const [inviteUser, setInviteUser] = useState<User | null>(null);
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofAsked, setProofAsked] = useState(false);
  const [proofRound, setProofRound] = useState(0);

  const resendInviteMutation = useMutation({
    mutationFn: ({ id, proof: inviteProof }: { id: string; proof?: FactorProof }) => {
      const path = `/v1/users/${id}/resend-invite`;
      return api
        .post(path, inviteProof != null ? { proof: inviteProof } : {})
        .catch(explainUserRefusal(path));
    },
    onError: (err: unknown) => {
      setProofFailure(proofRejection(err));
    },
    onSuccess: () => {
      toast({
        variant: 'success',
        title: t('users.inviteSent', { email: inviteUser?.email ?? '' }),
      });
      setInviteUser(null);
    },
  });

  function openResend(user: User): void {
    resendInviteMutation.reset();
    setProof(null);
    setProofFailure(null);
    setProofAsked(false);
    setProofRound((n) => n + 1);
    setInviteUser(user);
  }

  function confirmResend(): void {
    if (inviteUser == null) return;
    if (proofKinds.length > 0 && proof == null) {
      setProofAsked(true);
      return;
    }
    resendInviteMutation.mutate({ id: inviteUser.id, ...(proof != null ? { proof } : {}) });
  }

  function getRoleName(id: string): string {
    const name = roles?.find((r) => r.id === id)?.name;
    return name != null ? roleLabel(name, t) : id;
  }

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('users.title')}
        subtitle={t(showAccessFilter ? 'users.subtitle' : 'users.subtitleOwnSites')}
        actions={
          <CreateButton
            access="users:write"
            label={t('users.addUser')}
            onClick={() => {
              void navigate('/users/new');
            }}
          />
        }
      />

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('users.searchPlaceholder')}
            className="w-full"
          />
        );
        const filters = (
          <>
            <FormField id="field-users-role" label={t('users.role')} as="custom">
              <Select
                aria-label={t('users.role')}
                value={urlFilters.values.roleId}
                onChange={(e) => {
                  urlFilters.set({ roleId: e.target.value });
                }}
              >
                <option value="">{t('users.allRoles')}</option>
                {roles?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {roleLabel(r.name, t)}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="field-common-status" label={t('common.status')} as="custom">
              <Select
                aria-label={t('common.status')}
                value={urlFilters.values.status}
                onChange={(e) => {
                  urlFilters.set({ status: e.target.value });
                }}
              >
                <option value="">{t('users.allStatuses')}</option>
                <option value="active">{t('common.active')}</option>
                <option value="inactive">{t('common.inactive')}</option>
              </Select>
            </FormField>
            {showAccessFilter && (
              <FormField id="field-users-access" label={t('users.access.label')} as="custom">
                <Select
                  aria-label={t('users.access.label')}
                  value={urlFilters.values.accessScope}
                  onChange={(e) => {
                    urlFilters.set({ accessScope: e.target.value });
                  }}
                >
                  <option value="">{t('users.access.allScopes')}</option>
                  <option value="sites">{t('users.access.sites')}</option>
                  <option value="fleets">{t('users.access.fleets')}</option>
                </Select>
              </FormField>
            )}
          </>
        );
        const activeFilterCount =
          (urlFilters.values.roleId !== '' ? 1 : 0) +
          (urlFilters.values.status !== '' ? 1 : 0) +
          (urlFilters.values.accessScope !== '' ? 1 : 0);
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('users.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  urlFilters.clear();
                }}
              />
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="name" sort={listSort}>
                  {t('users.fullName')}
                </SortableTableHead>
                <SortableTableHead sortKey="email" sort={listSort}>
                  {t('common.email')}
                </SortableTableHead>
                <SortableTableHead sortKey="role" sort={listSort}>
                  {t('users.role')}
                </SortableTableHead>
                <TableHead>{t('users.access.label')}</TableHead>
                <SortableTableHead sortKey="status" sort={listSort}>
                  {t('common.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="lastLoginAt" sort={listSort}>
                  {t('users.lastLogin')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.created')}
                </SortableTableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={8}>
                  <LoadingState />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={8}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {users?.map((user) => (
                <TableRow
                  key={user.id}
                  data-testid={`user-row-${user.id}`}
                  className="cursor-pointer"
                  onClick={() => {
                    void navigate(`/users/${user.id}`);
                  }}
                >
                  <TableCell
                    className="font-medium text-link whitespace-nowrap"
                    data-testid="row-click-target"
                  >
                    <span className="inline-flex items-center gap-2">
                      <AccountAvatar
                        avatar={user.avatar}
                        firstName={user.firstName}
                        lastName={user.lastName}
                      />
                      {[user.firstName, user.lastName].filter(Boolean).join(' ') || '-'}
                    </span>
                  </TableCell>
                  <TableCell>{user.email}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{getRoleName(user.roleId)}</Badge>
                  </TableCell>
                  <TableCell className="max-w-64 text-sm">
                    {user.accessScope === 'fleets' ? (
                      <FleetNamesCell user={user} />
                    ) : user.hasAllSiteAccess ? (
                      t('users.allSites')
                    ) : (
                      t('users.sitesCount', { count: user.siteCount ?? 0 })
                    )}
                  </TableCell>
                  <TableCell>
                    {invitePending(user) ? (
                      <Badge variant="warning">{t('users.invitePending')}</Badge>
                    ) : (
                      <Badge variant={user.isActive ? 'default' : 'outline'}>
                        {user.isActive ? t('common.active') : t('common.inactive')}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {user.lastLoginAt != null
                      ? formatDateTime(user.lastLoginAt, timezone)
                      : t('common.never')}
                  </TableCell>
                  <TableCell>{formatDateTime(user.createdAt, timezone)}</TableCell>
                  <TableCell
                    className="text-right"
                    onClick={(e) => {
                      e.stopPropagation();
                    }}
                  >
                    {canWriteUsers && invitePending(user) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={resendInviteMutation.isPending}
                        onClick={() => {
                          openResend(user);
                        }}
                      >
                        <Send className="h-4 w-4" />
                        {t('users.resendInvite')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {users?.length === 0 && (
                <TableStateRow colSpan={8}>
                  <EmptyState>
                    {search !== '' ? t('common.noResults') : t('users.noUsersFound')}
                  </EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

      <Dialog
        open={inviteUser != null}
        onOpenChange={(open) => {
          if (!open) setInviteUser(null);
        }}
      >
        <DialogContent className="max-w-[95vw] md:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('users.resendInvite')}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              confirmResend();
            }}
          >
            <p className="text-sm text-muted-foreground">{inviteUser?.email}</p>
            {proofKinds.length > 0 && (
              <FactorProofField
                key={`resend-${String(proofRound)}`}
                idPrefix="user-resend-proof"
                kinds={proofKinds}
                codeMethod={mfaStatus?.mfaMethod ?? null}
                description={t('users.resendProofHint')}
                onChange={setProof}
                rejection={proofFailure}
                showMissing={proofAsked}
              />
            )}
            {resendInviteMutation.isError && <SaveError error={resendInviteMutation.error} />}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setInviteUser(null);
                }}
              />
              <Button type="submit" disabled={resendInviteMutation.isPending}>
                {t('users.resendInvite')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
