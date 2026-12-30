// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CancelButton } from '@/components/cancel-button';
import { MAX_PREPAID_CENTS } from '@evtivity/lib/prepaid-balance';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Select } from '@/components/ui/select';
import { CopyableId } from '@/components/copyable-id';
import { TokenStatusBadge } from '@/components/token/TokenStatusBadge';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DriverCombobox } from '@/components/driver-combobox';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { tokenValueError } from '@/lib/token-value-error';
import { getErrorMessage } from '@/lib/error-message';
import { useToast } from '@/components/ui/toast';
import { fromZonedInput, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { formatDateTime } from '@/lib/timezone';
import { formatCents } from '@/lib/formatting';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { useSavedToast } from '@/components/saved-message';
import { OCPP_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';
import { AddPrepaidMoneyDialog } from '@/components/token/AddPrepaidMoneyDialog';
import { CreateButton } from '@/components/create-button';
import { TokenFleetSelect } from '@/components/token/TokenFleetSelect';
import {
  TokenSessionsAtOnceField,
  parseSessionsAtOnceInput,
} from '@/components/token/TokenSessionsAtOnceField';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface TokenData {
  id: string;
  driverId: string | null;
  idToken: string;
  tokenType: string;
  label?: string | null;
  isActive: boolean;
  expiresAt?: string | null;
  revokedAt?: string | null;
  revokedReason?: string | null;
  deactivatedBy?: 'operator' | 'driver' | 'system' | 'fleet' | null;
  prepaidBalanceCents: number | null;
  createdAt: string;
  updatedAt: string;
  driverFirstName: string | null;
  driverLastName: string | null;
  driverEmail: string | null;
  /** The fleet that owns the card, null for a driver's own card. */
  fleetId?: string | null;
  fleetName?: string | null;
  /** The card's own sessions at once value, null for the company setting. */
  concurrentSessionLimit?: number | null;
  /** The company setting the card follows without its own value. */
  companySessionsAtOnce?: number;
}

interface TokenDetailsTabProps {
  token: TokenData;
  timezone: string;
}

function tokenForm(token: TokenData, timezone: string, unnamedDriver: string) {
  return {
    idToken: token.idToken,
    tokenType: token.tokenType,
    label: token.label ?? '',
    isActive: token.isActive,
    reason: token.revokedReason ?? '',
    fleetId: token.fleetId ?? '',
    expiresAt: toZonedInput(token.expiresAt, timezone),
    sessionsAtOnce:
      token.concurrentSessionLimit != null ? String(token.concurrentSessionLimit) : '',
    selectedDriver: token.driverId
      ? {
          id: token.driverId,
          name:
            token.driverFirstName != null
              ? `${token.driverFirstName} ${token.driverLastName ?? ''}`.trim()
              : unnamedDriver,
        }
      : null,
  };
}

export function TokenDetailsTab({ token, timezone }: TokenDetailsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { currency } = useCompanyCurrency();
  const { toast } = useToast();
  // A fleet card changes only with fleetCards:write and access to every site.
  const canWriteFleetCards = useHasPermission('fleetCards:write');
  const allSites = useHasAllSiteAccess();
  // Every card change needs tokens:write, as the token routes.
  const canWriteTokens = useHasPermission('tokens:write');
  // Linking a card to a driver, or changing that link, also needs drivers:write.
  const canWriteDrivers = useHasPermission('drivers:write');
  const cardWritable =
    canWriteTokens && (token.fleetId == null || (canWriteFleetCards && allSites));

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(
    tokenForm(token, timezone, t('common.unnamedDriver')),
    undefined,
    {
      recordId: editing ? token.id : 'closed',
    },
  );
  const {
    idToken,
    tokenType,
    label,
    isActive,
    reason,
    fleetId,
    expiresAt,
    sessionsAtOnce,
    selectedDriver,
  } = form;
  const setField = fieldSetter(setForm);
  const setIdToken = setField('idToken');
  const setTokenType = setField('tokenType');
  const setLabel = setField('label');
  const setIsActive = setField('isActive');
  const setReason = setField('reason');
  const setFleetId = setField('fleetId');
  const setExpiresAt = setField('expiresAt');
  const setSessionsAtOnce = setField('sessionsAtOnce');
  const setSelectedDriver = setField('selectedDriver');
  const [isPrepaid, setIsPrepaid] = useState(false);
  const [prepaidBalance, setPrepaidBalance] = useState('');
  // The balance the form was opened with: a save sends a balance only when
  // the operator changed it, with this value as the expected one, so a debit
  // in between is never overwritten (409 PREPAID_BALANCE_CONFLICT).
  const [loadedBalanceCents, setLoadedBalanceCents] = useState<number | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [addMoneyOpen, setAddMoneyOpen] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const updateMutation = useMutation({
    mutationFn: (body: {
      idToken?: string;
      tokenType?: string;
      label?: string | null;
      driverId?: string | null;
      fleetId?: string | null;
      isActive?: boolean;
      revokedReason?: string | null;
      expiresAt?: string | null;
      prepaidBalanceCents?: number | null;
      expectedPrepaidBalanceCents?: number | null;
      concurrentSessionLimit?: number | null;
    }) => api.patch<TokenData>(`/v1/tokens/${token.id}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['tokens', token.id] });
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.delete(`/v1/tokens/${token.id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      void navigate('/tokens');
    },
    onError: (err) => {
      setDeleteOpen(false);
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  function startEdit(): void {
    setIsPrepaid(token.prepaidBalanceCents != null);
    setLoadedBalanceCents(token.prepaidBalanceCents ?? null);
    setPrepaidBalance(
      token.prepaidBalanceCents != null ? centsToMajorInput(token.prepaidBalanceCents) : '',
    );
    // Without drivers:read the API sends no driver name: keep the driver by id,
    // so saving the form never unassigns it.
    setEditing(true);
  }

  const tokenBody = (values: typeof form) => ({
    idToken: values.idToken,
    tokenType: values.tokenType,
    label: values.label.trim() !== '' ? values.label.trim() : null,
    driverId: values.selectedDriver?.id ?? null,
    fleetId: values.fleetId === '' ? null : values.fleetId,
    isActive: values.isActive,
    revokedReason: values.reason.trim() === '' ? null : values.reason.trim(),
    expiresAt:
      values.expiresAt.trim() !== ''
        ? zonedInputToIso(values.expiresAt, timezone, token.expiresAt)
        : null,
    concurrentSessionLimit: parseSessionsAtOnceInput(values.sessionsAtOnce) ?? null,
  });

  const balanceUntouched =
    loadedBalanceCents != null &&
    isPrepaid &&
    prepaidBalance === centsToMajorInput(loadedBalanceCents);

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    // A value stored before the check stays: only a new value or type is checked.
    const changed = idToken !== base.idToken || form.tokenType !== base.tokenType;
    const valueError = changed ? tokenValueError(form.tokenType, idToken) : null;
    if (valueError != null) errors.idToken = t(valueError);
    if (expiresAt.trim() !== '' && Number.isNaN(fromZonedInput(expiresAt, timezone).getTime())) {
      errors.expiresAt = t('validation.invalidValue');
    }
    if (parseSessionsAtOnceInput(sessionsAtOnce) === undefined) {
      errors.sessionsAtOnce = t('tokens.sessionsAtOnceInvalid');
    }
    // The stored balance can be below zero (the last session cost more than was
    // left). Untouched it is kept, so the RFID card can always be saved and blocked.
    if (isPrepaid && !balanceUntouched) {
      const balanceCents = parseMajorInputToCents(prepaidBalance);
      if (prepaidBalance.trim() === '') {
        errors.prepaidBalance = t('validation.required');
      } else if (balanceCents == null) {
        errors.prepaidBalance = t('validation.invalidNumber');
      } else if (balanceCents > MAX_PREPAID_CENTS) {
        errors.prepaidBalance = t('validation.max', {
          max:
            currency != null
              ? formatCents(MAX_PREPAID_CENTS, currency)
              : centsToMajorInput(MAX_PREPAID_CENTS),
        });
      }
    }
    return errors;
  }

  const validationErrors = getValidationErrors();

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(validationErrors).length > 0) return;
    const balanceCents = balanceUntouched
      ? loadedBalanceCents
      : isPrepaid
        ? parseMajorInputToCents(prepaidBalance)
        : null;
    const { revokedReason, ...edited } = changedFields(tokenBody(form), tokenBody(base));
    updateMutation.mutate({
      ...edited,
      ...(!isActive && revokedReason !== undefined ? { revokedReason } : {}),
      ...(balanceCents !== loadedBalanceCents
        ? { prepaidBalanceCents: balanceCents, expectedPrepaidBalanceCents: loadedBalanceCents }
        : {}),
    });
  }

  return (
    <>
      <TabPanel
        title={t('common.details')}
        actions={
          !editing && cardWritable ? (
            <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
              {token.prepaidBalanceCents != null && currency != null && (
                <CreateButton
                  access={cardWritable}
                  label={t('tokens.addMoney')}
                  onClick={() => {
                    setAddMoneyOpen(true);
                  }}
                />
              )}
              <EditButton access={cardWritable} label={t('common.edit')} onClick={startEdit} />
              <RemoveButton
                access={cardWritable}
                label={t('common.delete')}
                onClick={() => {
                  setDeleteOpen(true);
                }}
              />
            </div>
          ) : undefined
        }
      >
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <FormField
              id="edit-idToken"
              label={t('tokens.token')}
              error={hasSubmitted && validationErrors.idToken}
            >
              <Input
                id="edit-idToken"
                value={idToken}
                onChange={(e) => {
                  setIdToken(e.target.value);
                }}
              />
            </FormField>
            <FormField id="edit-label" label={t('tokens.label')} as="custom">
              <Input
                id="edit-label"
                value={label}
                maxLength={100}
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
              <p className="text-sm text-muted-foreground">{t('tokens.labelHint')}</p>
            </FormField>
            <FormField id="edit-tokenType" label={t('tokens.type')}>
              <Select
                id="edit-tokenType"
                value={tokenType}
                onChange={(e) => {
                  setTokenType(e.target.value);
                }}
              >
                {OCPP_ID_TOKEN_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField
              id="tokens-driver"
              label={t('tokens.driver')}
              help={canWriteDrivers ? undefined : t('tokens.driverNeedsDriversWrite')}
            >
              <DriverCombobox
                id="tokens-driver"
                value={selectedDriver}
                onSelect={setSelectedDriver}
                disabled={!canWriteDrivers}
              />
            </FormField>
            <TokenFleetSelect
              id="edit-fleet"
              value={fleetId}
              onChange={setFleetId}
              current={
                token.fleetId != null ? { id: token.fleetId, name: token.fleetName ?? null } : null
              }
            />
            <CheckboxField
              id="edit-active"
              label={t('common.active')}
              checked={isActive}
              onChange={(e) => {
                setIsActive(e.target.checked);
              }}
            />
            {!isActive && (
              <FormField
                id="edit-revokedReason"
                label={t('tokens.deactivationReason')}
                help={t('tokens.deactivationReasonHint')}
              >
                <Input
                  id="edit-revokedReason"
                  value={reason}
                  maxLength={100}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              </FormField>
            )}
            <FormField
              id="edit-expiresAt"
              label={t('tokens.expiresAt')}
              as="custom"
              error={
                hasSubmitted && validationErrors.expiresAt ? validationErrors.expiresAt : undefined
              }
            >
              <DateTimeInput
                id="edit-expiresAt"
                value={expiresAt}
                onChange={(value) => {
                  setExpiresAt(value);
                }}
                invalid={hasSubmitted && validationErrors.expiresAt != null}
              />
              <p className="text-sm text-muted-foreground">{t('tokens.expiresAtHint')}</p>
            </FormField>
            <div className="space-y-2">
              <CheckboxField
                id="edit-prepaid"
                label={t('tokens.prepaid')}
                checked={isPrepaid}
                onChange={(e) => {
                  setIsPrepaid(e.target.checked);
                }}
              />
              <p className="text-sm text-muted-foreground">{t('tokens.prepaidHint')}</p>
            </div>
            {isPrepaid && (
              <FormField
                id="edit-prepaidBalance"
                label={
                  <>
                    {t('tokens.prepaidBalance')}
                    {currency != null ? ` (${currency})` : ''}
                  </>
                }
                help={token.prepaidBalanceCents != null ? t('tokens.balanceEditHint') : undefined}
                error={hasSubmitted && validationErrors.prepaidBalance}
              >
                <DecimalInput
                  id="edit-prepaidBalance"
                  value={prepaidBalance}
                  onChange={setPrepaidBalance}
                  allowNegative
                  decimalScale={2}
                />
              </FormField>
            )}
            <TokenSessionsAtOnceField
              id="edit-sessionsAtOnce"
              value={sessionsAtOnce}
              onChange={setSessionsAtOnce}
              companyValue={token.companySessionsAtOnce}
              error={hasSubmitted ? validationErrors.sessionsAtOnce : undefined}
            />
            {updateMutation.isError && <SaveError error={updateMutation.error} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setHasSubmitted(false);
                }}
              />
              <SaveButton access={cardWritable} isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('tokens.token')}>
              <CopyableId id={token.idToken} />
            </DescriptionItem>
            <DescriptionItem label={t('tokens.type')}>{token.tokenType}</DescriptionItem>
            <DescriptionItem label={t('tokens.driver')}>
              {token.driverId && token.driverFirstName ? (
                <EntityLink to={`/drivers/${token.driverId}`} className="hover:underline">
                  {token.driverFirstName} {token.driverLastName}
                </EntityLink>
              ) : token.driverId ? (
                // Without drivers:read the API sends no driver name.
                <span data-testid="token-driver-unnamed">{t('common.unnamedDriver')}</span>
              ) : (
                <span className="text-muted-foreground">{t('tokens.unassigned')}</span>
              )}
            </DescriptionItem>
            {token.fleetId != null && (
              <DescriptionItem label={t('tokens.fleet')}>
                <EntityLink to={`/fleets/${token.fleetId}`} className="hover:underline">
                  {token.fleetName ?? t('tokens.fleet')}
                </EntityLink>
              </DescriptionItem>
            )}
            <DescriptionItem label={t('common.status')}>
              <TokenStatusBadge token={token} />
            </DescriptionItem>
            <DescriptionItem label={t('tokens.expiresAt')}>
              {token.expiresAt != null ? (
                formatDateTime(token.expiresAt, timezone)
              ) : (
                <span className="text-muted-foreground">{t('tokens.noExpiry')}</span>
              )}
            </DescriptionItem>
            {!token.isActive && (
              <>
                <DescriptionItem label={t('tokens.deactivatedAt')}>
                  {token.revokedAt != null ? formatDateTime(token.revokedAt, timezone) : '-'}
                </DescriptionItem>
                <DescriptionItem label={t('tokens.deactivatedBy')}>
                  {token.deactivatedBy != null
                    ? t(`tokens.deactivatedByValue.${token.deactivatedBy}`)
                    : '-'}
                </DescriptionItem>
                {token.revokedReason != null && token.revokedReason !== '' && (
                  <DescriptionItem label={t('tokens.deactivationReason')}>
                    {token.revokedReason}
                  </DescriptionItem>
                )}
              </>
            )}
            <DescriptionItem label={t('tokens.prepaidBalance')}>
              {token.prepaidBalanceCents == null ? (
                <span className="text-muted-foreground">{t('tokens.notPrepaid')}</span>
              ) : currency != null ? (
                formatCents(token.prepaidBalanceCents, currency)
              ) : (
                // Never an amount without its currency.
                <span className="text-muted-foreground">{t('common.loading')}</span>
              )}
            </DescriptionItem>
            <DescriptionItem
              label={t('tokens.sessionsAtOnce')}
              valueTestId="token-sessions-at-once"
            >
              {token.prepaidBalanceCents != null
                ? t('tokens.sessionsAtOncePrepaid')
                : token.concurrentSessionLimit != null
                  ? token.concurrentSessionLimit
                  : t('tokens.sessionsAtOnceCompany', {
                      count: token.companySessionsAtOnce ?? 1,
                    })}
            </DescriptionItem>
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(token.createdAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('common.lastUpdated')}>
              {formatDateTime(token.updatedAt, timezone)}
            </DescriptionItem>
          </DescriptionList>
        )}
      </TabPanel>

      {addMoneyOpen && currency != null && (
        <AddPrepaidMoneyDialog
          tokenId={token.id}
          balanceCents={token.prepaidBalanceCents ?? null}
          currency={currency}
          onOpenChange={setAddMoneyOpen}
        />
      )}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('tokens.deleteConfirm')}
        description={t('tokens.deleteConfirmDescription')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />
    </>
  );
}
