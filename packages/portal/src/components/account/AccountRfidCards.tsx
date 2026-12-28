// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { normalizeRfidCardNumber, rfidCardNumberProblem } from '@evtivity/lib/rfid-card-number';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Nfc } from 'lucide-react';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Toggle } from '@/components/ui/toggle';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { usePortalFeatures, PORTAL_FEATURES_QUERY_KEY } from '@/hooks/use-portal-features';
import { getErrorMessage } from '@/lib/error-message';
import { RFID_CARD_TYPES, type RfidCardType } from '@evtivity/lib/id-token-types';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { EditIconButton } from '@/components/edit-icon-button';
import { FieldError, SaveError } from '@/components/ui/field-error';

interface DriverToken {
  id: string;
  idToken: string;
  tokenType: string;
  label?: string | null;
  isActive: boolean;
  expiresAt?: string | null;
  /** The operator deactivated the card: only the operator can reactivate it. */
  blockedByOperator?: boolean;
  /** A fleet owns the card: only the fleet changes it. */
  managedByFleet?: boolean;
  fleetName?: string | null;
  /** A fleet card while fleet management is off: stations refuse it. */
  refusedAtStations?: boolean;
}

/** The API refused a change because the operator manages the cards. */
function isSelfServiceRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.body as { code?: unknown } | null)?.code === 'RFID_SELF_SERVICE_DISABLED'
  );
}

function isExpired(token: DriverToken): boolean {
  return token.expiresAt != null && new Date(token.expiresAt).getTime() <= Date.now();
}

// RFID values authorize charging, so only the last 4 characters show. At most 8 dots before
// them, so a long number keeps its last characters on a phone.
function maskToken(value: string): string {
  if (value.length <= 4) return value;
  return `${'•'.repeat(Math.min(8, value.length - 4))}${value.slice(-4)}`;
}

const NUMBER_PROBLEM_I18N = {
  required: 'rfid.numberRequired',
  length: 'rfid.numberLength',
  characters: 'rfid.numberCharacters',
} as const;

export function AccountRfidCards(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // A driver knows no ISO number.
  const typeName = (type: string): string => t(`rfid.typesShort.${type}`, { defaultValue: type });
  const [addOpen, setAddOpen] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [newTokenType, setNewTokenType] = useState<RfidCardType>('ISO14443');
  const [newLabel, setNewLabel] = useState('');
  const [addError, setAddError] = useState('');
  const [addSubmitted, setAddSubmitted] = useState(false);
  const cardNumber = normalizeRfidCardNumber(newToken);
  const problem = rfidCardNumberProblem(newToken);
  const cardNumberError = problem == null ? null : t(NUMBER_PROBLEM_I18N[problem]);
  const [confirmDeactivate, setConfirmDeactivate] = useState<DriverToken | null>(null);
  const [renameToken, setRenameToken] = useState<DriverToken | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const {
    data: tokens,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-tokens'],
    queryFn: () => api.get<DriverToken[]>('/v1/portal/tokens'),
  });

  // The shared features read, so one request serves every reader.
  const { data: features } = usePortalFeatures();
  // Missing or still loading reads as on: an older API never refuses.
  const selfService = features?.rfidSelfServiceEnabled !== false;

  /** A screen opened before the operator turned self-service off: reload and close. */
  function onRefused(): void {
    void queryClient.invalidateQueries({ queryKey: PORTAL_FEATURES_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ['portal-tokens'] });
    setAddOpen(false);
    setRenameToken(null);
    setConfirmDeactivate(null);
  }

  const addMutation = useMutation({
    mutationFn: (body: { idToken: string; tokenType: RfidCardType; label?: string }) =>
      api.post<DriverToken>('/v1/portal/tokens', body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['portal-tokens'] });
      setNewToken('');
      setNewTokenType('ISO14443');
      setNewLabel('');
      setAddError('');
      setAddSubmitted(false);
      setAddOpen(false);
    },
    onError: (error) => {
      if (isSelfServiceRefusal(error)) {
        toast({ variant: 'destructive', title: getErrorMessage(error, t) });
        onRefused();
        return;
      }
      setAddError(
        error instanceof ApiError && error.status === 409
          ? t('rfid.duplicate')
          : getErrorMessage(error, t, 'rfid.addFailed'),
      );
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch<DriverToken>(`/v1/portal/tokens/${id}`, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['portal-tokens'] }),
    onError: (error) => {
      toast({ variant: 'destructive', title: getErrorMessage(error, t, 'rfid.toggleFailed') });
      if (isSelfServiceRefusal(error)) onRefused();
    },
  });

  const renameMutation = useMutation({
    mutationFn: ({ id, label }: { id: string; label: string | null }) =>
      api.patch<DriverToken>(`/v1/portal/tokens/${id}`, { label }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['portal-tokens'] });
      setRenameToken(null);
    },
    onError: (error) => {
      toast({ variant: 'destructive', title: getErrorMessage(error, t, 'rfid.renameFailed') });
      if (isSelfServiceRefusal(error)) onRefused();
    },
  });

  const sortedTokens = tokens
    ?.slice()
    .sort((a, b) => (a.isActive === b.isActive ? 0 : a.isActive ? -1 : 1));

  function onToggle(token: DriverToken, next: boolean): void {
    if (next) {
      toggleMutation.mutate({ id: token.id, isActive: true });
    } else {
      setConfirmDeactivate(token);
    }
  }

  return (
    <div className="space-y-4">
      {selfService ? (
        <CreateButton
          label={t('rfid.addCard')}
          fullWidth
          onClick={() => {
            setAddError('');
            setAddOpen(true);
          }}
        />
      ) : (
        <p className="rounded-md border p-3 text-sm text-muted-foreground" role="note">
          {t('rfid.managedByOperator')}
          {features.supportEnabled === true && (
            <>
              {' '}
              <Link to="/support" className="font-medium text-link hover:underline">
                {t('rfid.contactSupport')}
              </Link>
            </>
          )}
        </p>
      )}

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {sortedTokens != null && sortedTokens.length === 0 && (
        <div className="flex flex-col items-center gap-2 pt-8">
          <Nfc className="h-10 w-10 text-muted-foreground" />
          <EmptyState className="pt-0 pb-8">
            {selfService ? t('rfid.noCards') : t('rfid.noCardsAssigned')}
          </EmptyState>
        </div>
      )}

      <div className="space-y-2">
        {sortedTokens?.map((token) => (
          <Card key={token.id}>
            <CardContent className="flex items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                {token.label != null && token.label !== '' ? (
                  <>
                    <p className="truncate text-sm font-medium">{token.label}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {maskToken(token.idToken)} · {typeName(token.tokenType)}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="truncate text-sm font-medium">{maskToken(token.idToken)}</p>
                    <p className="text-xs text-muted-foreground">{typeName(token.tokenType)}</p>
                  </>
                )}
                {token.managedByFleet === true &&
                  (token.refusedAtStations === true || features?.fleetEnabled === false ? (
                    <FieldError data-testid="rfid-fleet-card-refused">
                      {t('rfid.fleetCardRefused')}
                    </FieldError>
                  ) : (
                    <p
                      className="text-xs text-muted-foreground"
                      data-testid="rfid-managed-by-fleet"
                    >
                      {t('rfid.managedByFleet', { fleet: token.fleetName ?? t('rfid.yourFleet') })}
                    </p>
                  ))}
                {token.blockedByOperator === true ? (
                  <FieldError>{t('rfid.blockedByOperator')}</FieldError>
                ) : token.isActive && isExpired(token) ? (
                  <FieldError>{t('rfid.expired')}</FieldError>
                ) : null}
              </div>
              {selfService && token.managedByFleet !== true && (
                <div className="flex shrink-0 items-center gap-2">
                  <EditIconButton
                    title={t('rfid.renameCard')}
                    onClick={() => {
                      setRenameValue(token.label ?? '');
                      setRenameToken(token);
                    }}
                  />
                  <Toggle
                    checked={token.isActive}
                    onCheckedChange={(next) => {
                      onToggle(token, next);
                    }}
                    disabled={toggleMutation.isPending || token.blockedByOperator === true}
                    aria-label={token.isActive ? t('rfid.removeCard') : t('rfid.reactivateCard')}
                  />
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <ConfirmDialog
        open={selfService && addOpen}
        onOpenChange={(open) => {
          if (!open) setAddOpen(false);
        }}
        title={t('rfid.addCard')}
        description={t('rfid.cardNumber')}
        confirmLabel={t('common.add')}
        variant="default"
        isPending={addMutation.isPending}
        onConfirm={() => {
          setAddSubmitted(true);
          if (cardNumberError != null) return false;
          addMutation.mutate({
            idToken: cardNumber,
            tokenType: newTokenType,
            ...(newLabel.trim() !== '' ? { label: newLabel.trim() } : {}),
          });
          return false;
        }}
      >
        <div className="space-y-2">
          <Input
            value={newToken}
            onChange={(e) => {
              setNewToken(e.target.value);
              setAddError('');
            }}
            placeholder={t('rfid.cardNumber')}
            aria-label={t('rfid.cardNumber')}
            invalid={addSubmitted && cardNumberError != null}
            aria-invalid={addSubmitted && cardNumberError != null ? true : undefined}
            autoFocus
          />
          {addSubmitted && cardNumberError != null && <FieldError>{cardNumberError}</FieldError>}
          <Select
            value={newTokenType}
            onChange={(e) => {
              setNewTokenType(e.target.value as RfidCardType);
            }}
            aria-label={t('rfid.tokenType')}
          >
            {RFID_CARD_TYPES.map((tt) => (
              <option key={tt} value={tt}>
                {t(`rfid.types.${tt}`)}
              </option>
            ))}
          </Select>
          <Input
            value={newLabel}
            onChange={(e) => {
              setNewLabel(e.target.value);
            }}
            placeholder={t('rfid.labelPlaceholder')}
            aria-label={t('rfid.label')}
            maxLength={100}
          />
          {addError !== '' && <SaveError>{addError}</SaveError>}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={selfService && renameToken != null}
        onOpenChange={(open) => {
          if (!open) setRenameToken(null);
        }}
        title={t('rfid.renameCard')}
        description={t('rfid.labelHint')}
        confirmLabel={t('common.save')}
        variant="default"
        isPending={renameMutation.isPending}
        onConfirm={() => {
          if (renameToken != null) {
            const label = renameValue.trim();
            renameMutation.mutate({ id: renameToken.id, label: label === '' ? null : label });
          }
          return false;
        }}
      >
        <Input
          value={renameValue}
          onChange={(e) => {
            setRenameValue(e.target.value);
          }}
          placeholder={t('rfid.labelPlaceholder')}
          aria-label={t('rfid.label')}
          maxLength={100}
          autoFocus
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={selfService && confirmDeactivate != null}
        onOpenChange={(open) => {
          if (!open) setConfirmDeactivate(null);
        }}
        title={t('rfid.confirmDeactivateTitle')}
        description={t('rfid.confirmDeactivateDescription')}
        confirmLabel={t('common.deactivate')}
        variant="destructive"
        isPending={toggleMutation.isPending}
        onConfirm={() => {
          if (confirmDeactivate != null) {
            toggleMutation.mutate(
              { id: confirmDeactivate.id, isActive: false },
              {
                onSuccess: () => {
                  setConfirmDeactivate(null);
                },
              },
            );
          }
          return false;
        }}
      />
    </div>
  );
}
