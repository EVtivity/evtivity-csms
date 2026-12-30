// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Key, AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { CopyButton } from '@/components/ui/copy-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { mergeOntoStored, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { API_BASE_URL } from '@/lib/config';
import { useAuth, useIsFleetUser } from '@/lib/auth';
import { useToast } from '@/components/ui/toast';
import { hasPermission, permissionCatalog } from '@evtivity/lib/permissions';
import { PermissionEditor } from '@/components/PermissionEditor';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { getErrorMessage } from '@/lib/error-message';
import { useWriteAllowed } from '@/lib/write-access';
import { wholeNumberError } from '@/lib/field-checks';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { useMfaStatus } from '@/components/profile/mfa-status';
import { EditIconButton } from '@/components/edit-icon-button';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

const CODE_TABS = ['cURL', 'JavaScript', 'Python'] as const;
type CodeTab = (typeof CODE_TABS)[number];

interface ApiKey {
  id: string;
  name: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  permissions: string[] | null;
  tokenSuffix: string | null;
}

interface CreateApiKeyResponse {
  id: string;
  name: string;
  rawToken: string;
  expiresAt: string | null;
  createdAt: string;
}

/** Whether new permissions give a key anything its scope did not (null: every permission). */
export function widensKeyScope(stored: string[] | null, next: readonly string[]): boolean {
  if (stored == null) return false;
  return next.some((p) => !hasPermission([...stored], p));
}

const EXPIRY_OPTIONS = [
  { value: '0', labelKey: 'settings.apiKeyNoExpiry' },
  { value: '30', labelKey: 'settings.apiKeyDays', days: 30 },
  { value: '60', labelKey: 'settings.apiKeyDays', days: 60 },
  { value: '90', labelKey: 'settings.apiKeyDays', days: 90 },
  { value: '180', labelKey: 'settings.apiKeyDays', days: 180 },
  { value: '365', labelKey: 'settings.apiKeyDays', days: 365 },
  { value: 'custom', labelKey: 'settings.apiKeyCustomDays' },
] as const;

const DEFAULT_EXPIRY = '90';

/** The API refuses a key name longer than this. */
const API_KEY_NAME_MAX = 255;

/** The API refuses a key that lives longer than this. */
const API_KEY_MAX_DAYS = 3650;

/** The rights of a key in one word: every right of its user, reads only, or how many. */
function rightsLabel(permissions: string[] | null, t: TFunction): string {
  if (permissions == null) return t('settings.apiKeyAllRights');
  if (permissions.every((p) => !p.endsWith(':write'))) return t('users.readOnlyRights');
  // As many as the dialog shows ticked: a read or write right covers its search right.
  const covered = permissionCatalog
    .all()
    .filter((p) => p.endsWith(':search') && !permissions.includes(p))
    .filter((p) => permissions.some((own) => own.split(':')[0] === p.split(':')[0]));
  return t('settings.apiKeyRightsCount', { count: permissions.length + covered.length });
}

export function ApiKeysSettings(): React.JSX.Element {
  const timezone = useUserTimezone();
  const canWriteKeys = useWriteAllowed('settings.apiKeys:write');
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const userPermissions = useAuth((s) => s.permissions);
  // A key never holds a permission its owner lacks (the API answers 403), so only these are offered.
  const ownPermissions = useMemo(
    () => permissionCatalog.all().filter((p) => hasPermission(userPermissions, p)),
    [userPermissions],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [expiryOption, setExpiryOption] = useState(DEFAULT_EXPIRY);
  const [customDays, setCustomDays] = useState('');
  const [createSubmitted, setCreateSubmitted] = useState(false);

  // Permission picker state for create dialog
  const [selectedKeyPerms, setSelectedKeyPerms] = useState<string[]>([]);

  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const [createdToken, setCreatedToken] = useState('');

  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [editKey, setEditKey] = useState<ApiKey | null>(null);
  const [editSubmitted, setEditSubmitted] = useState(false);
  const [codeTab, setCodeTab] = useState<CodeTab>('cURL');

  // A signed-in session proves the account again to create or widen a key.
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofAsked, setProofAsked] = useState(false);
  const [dialogError, setDialogError] = useState('');
  // Remounts the proof field for each dialog, so a proof never carries over.
  const [proofRound, setProofRound] = useState(0);

  function resetProof(): void {
    setProof(null);
    setProofFailure(null);
    setProofAsked(false);
    setDialogError('');
    setProofRound((n) => n + 1);
  }

  const {
    data: keys = [],
    isLoading: keysLoading,
    isLoadingError: keysError,
    refetch: refetchKeys,
  } = useQuery({
    queryKey: ['api-keys'],
    queryFn: () => api.get<ApiKey[]>('/v1/api-keys'),
  });

  // The permissions as the list holds them now, else as they were opened.
  const liveKey = editKey == null ? null : (keys.find((k) => k.id === editKey.id) ?? editKey);
  // A permission its owner lost since does nothing in a key and would refuse the save.
  const permissionsOf = (key: ApiKey | null): string[] =>
    key?.permissions?.filter((p) => hasPermission(userPermissions, p)) ?? userPermissions;
  const [editPerms, setEditPerms, , editBase] = useLoadedValues<string[]>(
    permissionsOf(liveKey),
    undefined,
    { recordId: editKey?.id ?? 'closed' },
  );

  const createMutation = useMutation({
    mutationFn: (body: {
      name: string;
      expiresInDays: number | null;
      permissions: string[];
      proof?: FactorProof;
    }) => api.post<CreateApiKeyResponse>('/v1/api-keys', body),
    onError: (err: unknown) => {
      setProofFailure(proofRejection(err));
      setDialogError(getErrorMessage(err, t));
    },
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      setCreateOpen(false);
      setName('');
      setExpiryOption(DEFAULT_EXPIRY);
      setCustomDays('');
      setCreatedToken(data.rawToken);
      setTokenDialogOpen(true);
    },
  });

  const revokeMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: string) => api.delete<{ success: boolean }>(`/v1/api-keys/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      toast({ title: t('settings.apiKeyRevoked'), variant: 'success' });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({
      id,
      permissions,
      proof: keyProof,
    }: {
      id: string;
      permissions: string[];
      proof?: FactorProof;
    }) => {
      // The list is saved as a whole: a permission another user gave or took
      // meanwhile stays as it is stored now.
      const now = (await api.get<ApiKey[]>('/v1/api-keys')).find((k) => k.id === id) ?? null;
      return api.patch<{ success: boolean }>(`/v1/api-keys/${id}`, {
        permissions: mergeOntoStored(permissions, editBase, permissionsOf(now ?? liveKey)),
        ...(keyProof != null ? { proof: keyProof } : {}),
      });
    },
    onError: (err: unknown) => {
      setProofFailure(proofRejection(err));
      setDialogError(getErrorMessage(err, t));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      setEditKey(null);
      toast({ title: t('settings.apiKeyUpdated'), variant: 'success' });
    },
  });

  function handleOpenCreate(): void {
    // Default: all user permissions selected
    setSelectedKeyPerms([...userPermissions]);
    resetProof();
    setCreateSubmitted(false);
    setCreateOpen(true);
  }

  function getCreateErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (name.trim() === '') errors['name'] = t('validation.required');
    else if (name.trim().length > API_KEY_NAME_MAX) {
      errors['name'] = t('validation.maxLength', { max: API_KEY_NAME_MAX });
    }
    if (expiryOption === 'custom') {
      const daysError = wholeNumberError(t, customDays, 1, API_KEY_MAX_DAYS);
      if (daysError != null) errors['customDays'] = daysError;
    }
    if (selectedKeyPerms.length === 0) errors['permissions'] = t('settings.apiKeyNoPermissions');
    return errors;
  }
  const createErrors = getCreateErrors();

  function handleCreate(): void {
    setCreateSubmitted(true);
    if (Object.keys(createErrors).length > 0) return;
    let expiresInDays: number | null = null;
    if (expiryOption === 'custom') {
      expiresInDays = Number(customDays);
    } else if (expiryOption !== '0') {
      expiresInDays = parseInt(expiryOption, 10);
    }

    if (proofKinds.length > 0 && proof == null) {
      setProofAsked(true);
      return;
    }
    setDialogError('');

    createMutation.mutate({
      name: name.trim(),
      expiresInDays,
      permissions: selectedKeyPerms,
      ...(proof != null ? { proof } : {}),
    });
  }

  const editWidens =
    editKey != null && proofKinds.length > 0 && widensKeyScope(editKey.permissions, editPerms);
  const editPermsError = editPerms.length === 0 ? t('settings.apiKeyNoPermissions') : null;

  function handleUpdate(): void {
    if (editKey == null) return;
    setEditSubmitted(true);
    if (editPermsError != null) return;
    if (editWidens && proof == null) {
      setProofAsked(true);
      return;
    }
    setDialogError('');
    updateMutation.mutate({
      id: editKey.id,
      permissions: editPerms,
      ...(editWidens && proof != null ? { proof } : {}),
    });
  }

  function isExpired(expiresAt: string | null): boolean {
    if (expiresAt == null) return false;
    return new Date(expiresAt) < new Date();
  }

  const isFleetUser = useIsFleetUser();
  const apiUrl = API_BASE_URL || window.location.origin;

  // A fleet user has no station permission: its example reads its own fleets.
  const examplePath = isFleetUser ? '/v1/fleets' : '/v1/stations';

  function getCodeExample(tab: CodeTab): string {
    switch (tab) {
      case 'cURL':
        return `curl -X GET "${apiUrl}${examplePath}" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json"`;
      case 'JavaScript':
        return `const response = await fetch("${apiUrl}${examplePath}", {
  headers: {
    "Authorization": "Bearer YOUR_API_KEY",
    "Content-Type": "application/json",
  },
});

const data = await response.json();
console.log(data);`;
      case 'Python':
        return `import requests

response = requests.get(
    "${apiUrl}${examplePath}",
    headers={
        "Authorization": "Bearer YOUR_API_KEY",
        "Content-Type": "application/json",
    },
)

data = response.json()
print(data)`;
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>{t('settings.apiKeys')}</CardTitle>
            <CreateButton
              access="settings.apiKeys:write"
              label={t('settings.createApiKey')}
              onClick={handleOpenCreate}
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('settings.apiKeysDescription')}</p>

          {keysLoading ? (
            <LoadingState />
          ) : keysError ? (
            <ErrorState
              onRetry={() => {
                void refetchKeys();
              }}
            />
          ) : keys.length === 0 ? (
            <EmptyState
              icon={Key}
              title={t(canWriteKeys ? 'settings.noApiKeys' : 'settings.noApiKeysView')}
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('settings.apiKeyNameColumn')}</TableHead>
                    <TableHead>{t('settings.apiKeyKeyColumn')}</TableHead>
                    <TableHead>{t('settings.apiKeyPermissions')}</TableHead>
                    <TableHead>{t('settings.apiKeyCreatedColumn')}</TableHead>
                    <TableHead>{t('settings.apiKeyLastUsedColumn')}</TableHead>
                    <TableHead>{t('settings.apiKeyExpiresColumn')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keys.map((key) => (
                    <TableRow key={key.id}>
                      <TableCell className="font-medium">{key.name}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {key.tokenSuffix != null ? `...${key.tokenSuffix}` : '-'}
                      </TableCell>
                      <TableCell>{rightsLabel(key.permissions, t)}</TableCell>
                      <TableCell>{formatDate(key.createdAt, timezone)}</TableCell>
                      <TableCell>
                        {key.lastUsedAt != null
                          ? formatDate(key.lastUsedAt, timezone)
                          : t('settings.apiKeyNeverUsed')}
                      </TableCell>
                      <TableCell>
                        {key.expiresAt == null ? (
                          t('settings.apiKeyNever')
                        ) : isExpired(key.expiresAt) ? (
                          <Badge variant="destructive">{t('settings.apiKeyExpired')}</Badge>
                        ) : (
                          formatDate(key.expiresAt, timezone)
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <EditIconButton
                          access="settings.apiKeys:write"
                          title={t('settings.apiKeyEditPermissions')}
                          onClick={() => {
                            resetProof();
                            setEditSubmitted(false);
                            setEditKey(key);
                          }}
                        />
                        <RemoveIconButton
                          access="settings.apiKeys:write"
                          title={t('settings.apiKeyRevoke')}
                          onClick={() => {
                            setRevokeId(key.id);
                          }}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>

        {/* Create Key Dialog */}
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('settings.createApiKey')}</DialogTitle>
            </DialogHeader>
            <form
              className="grid gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                handleCreate();
              }}
            >
              <FormField
                id="api-key-name"
                label={t('settings.apiKeyName')}
                error={
                  createSubmitted && createErrors['name'] != null ? createErrors['name'] : undefined
                }
              >
                <Input
                  id="api-key-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                  placeholder={t('settings.apiKeyNamePlaceholder')}
                />
              </FormField>
              <FormField id="api-key-expiry-select" label={t('settings.apiKeyExpiry')}>
                <Select
                  id="api-key-expiry-select"
                  value={expiryOption}
                  onChange={(e) => {
                    setExpiryOption(e.target.value);
                  }}
                >
                  {EXPIRY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.value === '0' || opt.value === 'custom'
                        ? t(opt.labelKey)
                        : t(opt.labelKey, { count: opt.days })}
                    </option>
                  ))}
                </Select>
              </FormField>
              {expiryOption === 'custom' && (
                <FormField
                  id="api-key-custom-days"
                  label={t('settings.apiKeyCustomDays')}
                  error={
                    createSubmitted && createErrors['customDays'] != null
                      ? createErrors['customDays']
                      : undefined
                  }
                >
                  <Input
                    id="api-key-custom-days"
                    type="number"
                    inputMode="numeric"
                    value={customDays}
                    onChange={(e) => {
                      setCustomDays(e.target.value);
                    }}
                  />
                </FormField>
              )}
              {userPermissions.length > 0 && (
                <FormField
                  id="api-key-permissions"
                  as="group"
                  label={t('settings.apiKeyPermissions')}
                  help={t('settings.apiKeyPermissionsDescription')}
                  error={createSubmitted ? createErrors['permissions'] : undefined}
                >
                  <PermissionEditor
                    value={selectedKeyPerms}
                    onChange={setSelectedKeyPerms}
                    columns={1}
                    maxHeight="14rem"
                    allowed={ownPermissions}
                    presets={userPermissions}
                  />
                </FormField>
              )}
              {proofKinds.length > 0 && (
                <FactorProofField
                  key={`create-${String(proofRound)}`}
                  idPrefix="api-key-create-proof"
                  kinds={proofKinds}
                  codeMethod={mfaStatus?.mfaMethod ?? null}
                  description={t('settings.apiKeyProofHint')}
                  onChange={setProof}
                  rejection={proofFailure}
                  showMissing={proofAsked}
                />
              )}
              {dialogError !== '' && <SaveError>{dialogError}</SaveError>}
              <DialogFooter>
                <CancelButton
                  onClick={() => {
                    setCreateOpen(false);
                  }}
                />
                <CreateButton
                  access="settings.apiKeys:write"
                  type="submit"
                  disabled={createMutation.isPending}
                  label={t('settings.createApiKey')}
                />
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Show Token Dialog */}
        <Dialog
          open={tokenDialogOpen}
          onOpenChange={(open) => {
            if (!open) {
              setCreatedToken('');
            }
            setTokenDialogOpen(open);
          }}
        >
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('settings.apiKeyCreated')}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-4">
              <Alert variant="warning">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{t('settings.apiKeyCreatedDescription')}</AlertDescription>
              </Alert>
              <div className="grid grid-cols-2 gap-2 [&>*:last-child:nth-child(odd)]:col-span-2 sm:flex">
                <Input value={createdToken} readOnly className="flex-1" />
                <CopyButton value={createdToken} size="icon" />
              </div>
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  setTokenDialogOpen(false);
                  setCreatedToken('');
                }}
              >
                {t('common.done')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Revoke Confirm Dialog */}
        <ConfirmDialog
          open={revokeId != null}
          onOpenChange={(open) => {
            if (!open) setRevokeId(null);
          }}
          title={t('settings.apiKeyRevoke')}
          description={t('settings.apiKeyRevokeConfirm')}
          confirmLabel={t('settings.apiKeyRevoke')}
          variant="destructive"
          isPending={revokeMutation.isPending}
          onConfirm={() => {
            if (revokeId != null) {
              revokeMutation.mutate(revokeId);
            }
          }}
        />

        {/* Edit Permissions Dialog */}
        <Dialog
          open={editKey != null}
          onOpenChange={(open) => {
            if (!open) setEditKey(null);
          }}
        >
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('settings.apiKeyEditPermissions')}</DialogTitle>
            </DialogHeader>
            <form
              className="grid gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                handleUpdate();
              }}
            >
              <p className="text-sm text-muted-foreground">{editKey?.name}</p>
              <PermissionEditor
                value={editPerms}
                onChange={setEditPerms}
                columns={1}
                maxHeight="14rem"
                allowed={ownPermissions}
              />
              {editSubmitted && editPermsError != null && <FieldError>{editPermsError}</FieldError>}
              {editWidens && (
                <FactorProofField
                  key={`edit-${String(proofRound)}`}
                  idPrefix="api-key-edit-proof"
                  kinds={proofKinds}
                  codeMethod={mfaStatus?.mfaMethod ?? null}
                  description={t('settings.apiKeyWidenProofHint')}
                  onChange={setProof}
                  rejection={proofFailure}
                  showMissing={proofAsked}
                />
              )}
              {dialogError !== '' && <SaveError>{dialogError}</SaveError>}
              <DialogFooter>
                <CancelButton
                  onClick={() => {
                    setEditKey(null);
                  }}
                />
                <Button type="submit" disabled={updateMutation.isPending}>
                  {t('common.save')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </Card>

      {/* Quick Start Code Examples */}
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.apiKeyQuickStart')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {t('settings.apiKeyQuickStartDescription')}
          </p>
          <Tabs
            value={codeTab}
            onValueChange={(value) => {
              const next = CODE_TABS.find((tab) => tab === value);
              if (next != null) setCodeTab(next);
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <TabsList className="min-w-0">
                {CODE_TABS.map((tab) => (
                  <TabsTrigger key={tab} value={tab}>
                    {tab}
                  </TabsTrigger>
                ))}
              </TabsList>
              <CopyButton
                value={getCodeExample(codeTab)}
                label={t('settings.copyCode')}
                variant="ghost"
                size="icon-sm"
              />
            </div>
            {CODE_TABS.map((tab) => (
              <TabsContent key={tab} value={tab}>
                <pre className="rounded-lg border border-border p-4 text-sm overflow-x-auto bg-muted/30">
                  <code>{getCodeExample(tab)}</code>
                </pre>
              </TabsContent>
            ))}
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
