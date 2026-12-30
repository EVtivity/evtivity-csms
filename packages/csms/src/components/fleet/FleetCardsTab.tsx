// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  FLEET_USER_CARD_TYPES,
  isFleetUserCardType,
  PORTAL_ID_TOKEN_TYPES,
} from '@evtivity/lib/id-token-types';
import { TabPanel } from '@/components/ui/tab-panel';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Pagination } from '@/components/ui/pagination';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { GuidedEmptyState } from '@/components/ui/guided-empty-state';
import { CreateButton } from '@/components/create-button';
import { ImportButton } from '@/components/import-button';
import { FleetCardImportDialog } from '@/components/fleet/FleetCardImportDialog';
import { EditIconButton } from '@/components/edit-icon-button';
import { HistoryIconButton } from '@/components/history-icon-button';
import { FleetCardHistoryDialog } from '@/components/fleet/FleetCardHistoryDialog';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { SaveButton } from '@/components/save-button';
import { SearchInput } from '@/components/search-input';
import { useSavedToast } from '@/components/saved-message';
import {
  FleetMemberCombobox,
  fleetMemberName,
  type FleetMemberSelection,
} from '@/components/fleet/FleetMemberCombobox';
import { useToast } from '@/components/ui/toast';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission, useIsFleetUser } from '@/lib/auth';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import {
  FleetCardMonthSpend,
  FleetCardMonthlyLimitField,
  monthlyLimitInput,
  parseMonthlyLimitInput,
} from '@/components/fleet/FleetCardMonthlyLimitField';
import type { FleetCardChargeScope } from '@evtivity/lib/fleet-usage-limits';
import {
  chargeSitesValid,
  CARD_USAGE_LIMIT_FIELDS,
  FleetCardChargeScopeField,
  FleetCardScopeText,
  FleetCardUsageLimitFields,
  isSameSiteSet,
  parseUsageLimits,
  usageLimitInput,
  type CardUsageLimitField,
  type CardUsageLimitInputs,
} from '@/components/fleet/FleetCardChargeFields';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { apiFieldErrors } from '@evtivity/lib/api-field-errors';
import { ApiError } from '@/lib/api';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

export type FleetCardStatus = 'active' | 'suspended' | 'deactivated';

export interface FleetCard {
  id: string;
  idToken: string;
  tokenType: string;
  label: string | null;
  isActive: boolean;
  status: FleetCardStatus;
  blockedByOperator: boolean;
  driver: { id: string; firstName: string | null; lastName: string | null } | null;
  monthlyLimitCents: number | null;
  /** Null without payments:read, or for a site-restricted operator. */
  monthSpentCents: number | null;
  chargeScope: FleetCardChargeScope;
  chargeSiteIds: string[];
  dailySessionLimit: number | null;
  concurrentSessionLimit: number | null;
  monthlyEnergyLimitKwh: number | null;
  createdAt: string;
  updatedAt: string;
}

/** What turning an RFID card off does not do: a fleet user cannot stop the session itself. */
function runningSessionText(t: TFunction, isFleetUser: boolean): string {
  const goesOn = t('fleets.cards.runningSessionGoesOn');
  return isFleetUser ? `${goesOn} ${t('fleets.cards.askOperatorToStop')}` : goesOn;
}

/** The RFID card left the fleet, or somebody deleted it: the fleet pages never say token. */
function isCardGone(error: unknown): boolean {
  return getApiErrorCode(error) === 'TOKEN_NOT_FOUND';
}

function refusalBody(error: unknown): unknown {
  return error instanceof ApiError ? error.body : null;
}

const EMPTY_USAGE_INPUTS: CardUsageLimitInputs = {
  dailySessionLimit: '',
  concurrentSessionLimit: '',
  monthlyEnergyLimitKwh: '',
};

function cardUsageInputs(card: Pick<FleetCard, CardUsageLimitField>): CardUsageLimitInputs {
  return {
    dailySessionLimit: usageLimitInput(card.dailySessionLimit),
    concurrentSessionLimit: usageLimitInput(card.concurrentSessionLimit),
    monthlyEnergyLimitKwh: usageLimitInput(card.monthlyEnergyLimitKwh),
  };
}

const STATUS_VARIANT: Record<FleetCardStatus, 'success' | 'warning' | 'outline'> = {
  active: 'success',
  suspended: 'warning',
  deactivated: 'outline',
};

/** The member a card is given to, as the member picker shows it. */
function cardMember(card: FleetCard): FleetMemberSelection | null {
  return card.driver == null ? null : { id: card.driver.id, name: fleetMemberName(card.driver) };
}

/**
 * Why the active checkbox of a card is locked, or null: a deactivated card is
 * never turned on again here, and a fleet user cannot turn on a card an
 * operator turned off.
 */
export function fleetCardActiveLock(
  card: Pick<FleetCard, 'status' | 'blockedByOperator'>,
  isFleetUser: boolean,
): 'deactivated' | 'blockedByOperator' | null {
  if (card.status === 'deactivated') return 'deactivated';
  if (card.blockedByOperator && isFleetUser) return 'blockedByOperator';
  return null;
}

/** The longest RFID card number the API takes. */
const ID_TOKEN_MAX_LENGTH = 255;

interface FleetCardsTabProps {
  fleetId: string;
}

/**
 * The RFID cards a fleet owns: list, add and edit (a fleet user turns a card
 * off or on there); only an operator deactivates a card for good.
 */
export function FleetCardsTab({ fleetId }: FleetCardsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isFleetUser = useIsFleetUser();
  // Fleet card writes are for the fleet's own users and all-site operators.
  const allSites = useHasAllSiteAccess();
  const canWrite = useHasPermission('fleetCards:write') && (isFleetUser || allSites);
  const canDeactivate = canWrite && !isFleetUser;
  const { page, setPage, pageSize, pageCount } = useListPage();
  const [search, setSearch] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editCard, setEditCard] = useState<FleetCard | null>(null);
  const [deactivateCard, setDeactivateCard] = useState<FleetCard | null>(null);
  const [historyCard, setHistoryCard] = useState<FleetCard | null>(null);
  const currency = useCompanyCurrency().currency ?? '';

  const query = new URLSearchParams({ page: String(page), limit: String(pageSize) });
  if (search !== '') query.set('search', search);

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['fleets', fleetId, 'cards', page, pageSize, search],
    queryFn: () =>
      api.get<{ data: FleetCard[]; total: number }>(
        `/v1/fleets/${fleetId}/cards?${query.toString()}`,
      ),
  });

  const deactivate = useMutation({
    mutationFn: (card: FleetCard) => api.delete(`/v1/fleets/${fleetId}/cards/${card.id}`),
    onSuccess: () => {
      setDeactivateCard(null);
    },
    onError: (err: unknown) => {
      if (!isCardGone(err)) return;
      toast({ variant: 'destructive', title: t('fleets.cards.gone') });
      setDeactivateCard(null);
    },
    // Also after a refusal: another person may have changed the RFID card.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'cards'] }),
  });

  const rows = data?.data ?? [];
  const totalPages = pageCount(data?.total ?? 0);
  const colSpan = 8;
  // A fleet without any card yet: the empty list says how to start and holds the add actions.
  const noCardsYet = !isLoading && !isError && rows.length === 0 && search === '';
  const showHeaderActions = canWrite && !noCardsYet;
  const openImport = (): void => {
    setImportOpen(true);
  };
  const openAdd = (): void => {
    setAddOpen(true);
  };

  return (
    <>
      <TabPanel
        title={t('fleets.cards.title')}
        description={t('fleets.cards.description')}
        actions={
          <>
            <SearchInput
              value={search}
              onDebouncedChange={(value) => {
                setSearch(value);
                setPage(1);
              }}
              placeholder={t('fleets.cards.searchPlaceholder')}
              className="sm:min-w-40 sm:max-w-sm sm:flex-1"
            />
            {showHeaderActions && (
              <ImportButton
                access={canWrite}
                label={t('fleets.cards.import.open')}
                onClick={openImport}
              />
            )}
            {showHeaderActions && (
              <CreateButton
                access={canWrite}
                label={t('fleets.cards.addCard')}
                testId="fleet-card-add"
                onClick={openAdd}
              />
            )}
          </>
        }
        actionsPosition="fill"
      >
        {noCardsYet ? (
          // Outside the table: on a phone the wide table would center the text off screen.
          <GuidedEmptyState
            title={t('fleets.cards.empty.title')}
            description={t(
              canWrite ? 'fleets.cards.empty.description' : 'fleets.cards.empty.readOnly',
            )}
            actions={
              canWrite ? (
                <>
                  <ImportButton
                    access={canWrite}
                    label={t('fleets.cards.import.open')}
                    onClick={openImport}
                  />
                  <CreateButton
                    access={canWrite}
                    label={t('fleets.cards.addCard')}
                    testId="fleet-card-add"
                    onClick={openAdd}
                  />
                </>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('fleets.cards.value')}</TableHead>
                  <TableHead>{t('tokens.type')}</TableHead>
                  <TableHead>{t('tokens.label')}</TableHead>
                  <TableHead>{t('fleets.cards.member')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead>{t('fleets.cards.chargeScope.column')}</TableHead>
                  <TableHead>{t('fleets.cards.monthlyLimit.column')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && (
                  <TableStateRow colSpan={colSpan}>
                    <LoadingState />
                  </TableStateRow>
                )}
                {isError && (
                  <TableStateRow colSpan={colSpan}>
                    <ErrorState
                      onRetry={() => {
                        void refetch();
                      }}
                    />
                  </TableStateRow>
                )}
                {!isLoading && !isError && rows.length === 0 && search !== '' && (
                  <TableStateRow colSpan={colSpan}>
                    <EmptyState>{t('fleets.cards.noCards')}</EmptyState>
                  </TableStateRow>
                )}
                {rows.map((card) => (
                  <TableRow key={card.id} data-testid={`fleet-card-row-${card.id}`}>
                    <TableCell className="font-medium wrap-anywhere">{card.idToken}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {isFleetUser && isFleetUserCardType(card.tokenType)
                        ? t(`fleets.cards.typesShort.${card.tokenType}`)
                        : card.tokenType}
                    </TableCell>
                    <TableCell className="wrap-anywhere">{card.label ?? ''}</TableCell>
                    <TableCell>
                      {card.driver != null ? (
                        fleetMemberName(card.driver)
                      ) : (
                        <span className="text-muted-foreground">{t('fleets.cards.noMember')}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[card.status]}>
                        {t(`fleets.cards.status.${card.status}`)}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <FleetCardScopeText
                        scope={card.chargeScope}
                        siteCount={card.chargeSiteIds.length}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      <FleetCardMonthSpend
                        spentCents={card.monthSpentCents}
                        limitCents={card.monthlyLimitCents}
                        currency={currency}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <HistoryIconButton
                          title={t('fleets.cards.history.open')}
                          onClick={() => {
                            setHistoryCard(card);
                          }}
                        />
                        {canWrite && (
                          <EditIconButton
                            access={canWrite}
                            title={t('fleets.cards.editCard')}
                            onClick={() => {
                              setEditCard(card);
                            }}
                          />
                        )}
                        {canDeactivate && card.status !== 'deactivated' && (
                          <RemoveIconButton
                            access={canDeactivate}
                            title={t('fleets.cards.deactivate')}
                            onClick={() => {
                              deactivate.reset();
                              setDeactivateCard(card);
                            }}
                          />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </TabPanel>

      {addOpen && (
        <FleetCardAddDialog
          fleetId={fleetId}
          onClose={() => {
            setAddOpen(false);
          }}
        />
      )}
      {editCard != null && (
        <FleetCardEditDialog
          fleetId={fleetId}
          card={editCard}
          onClose={() => {
            setEditCard(null);
          }}
        />
      )}
      {historyCard != null && (
        <FleetCardHistoryDialog
          fleetId={fleetId}
          card={historyCard}
          onClose={() => {
            setHistoryCard(null);
          }}
        />
      )}
      <ConfirmDialog
        open={deactivateCard != null}
        onOpenChange={(open) => {
          if (!open) setDeactivateCard(null);
        }}
        title={t('fleets.cards.deactivateTitle')}
        description={`${t('fleets.cards.deactivateDescription', {
          value: deactivateCard?.idToken ?? '',
        })} ${runningSessionText(t, isFleetUser)}`}
        confirmLabel={t('fleets.cards.deactivate')}
        isPending={deactivate.isPending}
        onConfirm={() => {
          if (deactivateCard != null) deactivate.mutate(deactivateCard);
          return false;
        }}
      >
        {deactivate.isError && <SaveError error={deactivate.error} />}
      </ConfirmDialog>
      {canWrite && (
        <FleetCardImportDialog fleetId={fleetId} open={importOpen} onOpenChange={setImportOpen} />
      )}
    </>
  );
}

/** A fleet user reads a card type in plain words; operators read the OCPP type. */
function fleetCardTypeLabel(tokenType: string, isFleetUser: boolean, t: TFunction): string {
  return isFleetUser && isFleetUserCardType(tokenType)
    ? t(`fleets.cards.types.${tokenType}`)
    : tokenType;
}

/** How the RFID card stands that is already in this fleet; null when it belongs elsewhere. */
function statusInThisFleet(error: unknown): 'active' | 'suspended' | 'deactivated' | null {
  const status = (refusalBody(error) as { details?: { status?: unknown } } | null)?.details?.status;
  return status === 'active' || status === 'suspended' || status === 'deactivated' ? status : null;
}

/** With `statusInThisFleet`: an operator turned the RFID card off. */
function isBlockedByOperator(error: unknown): boolean {
  const body = refusalBody(error) as { details?: { blockedByOperator?: unknown } } | null;
  return body?.details?.blockedByOperator === true;
}

function FleetCardAddDialog({
  fleetId,
  onClose,
}: {
  fleetId: string;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const isFleetUser = useIsFleetUser();
  const [idToken, setIdToken] = useState('');
  const [tokenType, setTokenType] = useState<string>('ISO14443');
  const [label, setLabel] = useState('');
  const [member, setMember] = useState<FleetMemberSelection | null>(null);
  const [limit, setLimit] = useState('');
  const [scope, setScope] = useState<FleetCardChargeScope>('network');
  // Only a choice is sent: an RFID card that is added again keeps its sites otherwise.
  const [scopeChosen, setScopeChosen] = useState(false);
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [usage, setUsage] = useState<CardUsageLimitInputs>(EMPTY_USAGE_INPUTS);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const currency = useCompanyCurrency().currency ?? '';
  const limitCents = parseMonthlyLimitInput(limit);
  const usageLimits = parseUsageLimits(usage);

  const mutation = useMutation({
    mutationFn: () =>
      api.post(`/v1/fleets/${fleetId}/cards`, {
        idToken: idToken.trim(),
        tokenType,
        ...(label.trim() !== '' ? { label: label.trim() } : {}),
        ...(member != null ? { driverId: member.id } : {}),
        ...(typeof limitCents === 'number' ? { monthlyLimitCents: limitCents } : {}),
        ...(scopeChosen ? { chargeScope: scope } : {}),
        ...(scope === 'sites' ? { chargeSiteIds: siteIds } : {}),
        ...Object.fromEntries(
          CARD_USAGE_LIMIT_FIELDS.flatMap(({ field }) =>
            usageLimits.values[field] != null ? [[field, usageLimits.values[field]]] : [],
          ),
        ),
      }),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'cards'] });
      onClose();
    },
  });

  // One answer for every value the operator's network refuses (in use, a vehicle id).
  const known = getApiErrorCode(mutation.error) === 'TOKEN_DUPLICATE';
  const inThisFleet = known ? statusInThisFleet(mutation.error) : null;
  // A fleet user cannot turn it on in its row.
  const blockedInThisFleet =
    isFleetUser && inThisFleet === 'suspended' && isBlockedByOperator(mutation.error);
  const valueRefused = !known && 'idToken' in apiFieldErrors(refusalBody(mutation.error));

  const errors: Record<string, string> = {};
  if (idToken.trim() === '') errors['idToken'] = t('validation.required');
  else if (idToken.trim().length > ID_TOKEN_MAX_LENGTH)
    errors['idToken'] = t('validation.maxLength', { max: ID_TOKEN_MAX_LENGTH });
  if (limitCents === 'invalid') errors['limit'] = t('fleets.cards.monthlyLimit.invalid');
  if (!chargeSitesValid(scope, siteIds))
    errors['sites'] = t('fleets.cards.chargeScope.sitesRequired');
  if (usageLimits.invalid.length > 0) errors['usage'] = 'invalid';

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    mutation.mutate();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fleets.cards.addCard')}</DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit} noValidate>
          <DialogBody className="grid gap-4">
            <FormField
              id="fleet-card-value"
              label={t('fleets.cards.value')}
              error={
                (hasSubmitted && errors['idToken']) ||
                (valueRefused ? t('fleets.cards.valueRefused') : undefined) ||
                (blockedInThisFleet ? t('fleets.cards.lockedByOperator') : undefined) ||
                (inThisFleet != null ? t(`fleets.cards.inThisFleet.${inThisFleet}`) : undefined) ||
                (known ? t('fleets.cards.valueKnown') : undefined)
              }
            >
              <Input
                id="fleet-card-value"
                value={idToken}
                onChange={(e) => {
                  setIdToken(e.target.value);
                  mutation.reset();
                }}
              />
            </FormField>
            <FormField id="fleet-card-type" label={t('tokens.type')}>
              <Select
                id="fleet-card-type"
                value={tokenType}
                onChange={(e) => {
                  setTokenType(e.target.value);
                }}
              >
                {isFleetUser
                  ? FLEET_USER_CARD_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`fleets.cards.types.${type}`)}
                      </option>
                    ))
                  : PORTAL_ID_TOKEN_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {`${type} - ${t(`fleets.cards.typeHints.${type}`)}`}
                      </option>
                    ))}
              </Select>
            </FormField>
            <FormField
              id="fleet-card-label"
              label={t('tokens.label')}
              help={t('fleets.cards.labelHint')}
            >
              <Input
                id="fleet-card-label"
                value={label}
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="fleet-card-member"
              label={t('fleets.cards.member')}
              help={t('fleets.cards.memberHint')}
            >
              <FleetMemberCombobox
                id="fleet-card-member"
                fleetId={fleetId}
                value={member}
                onSelect={setMember}
              />
            </FormField>
            <FleetCardMonthlyLimitField
              id="fleet-card-limit"
              value={limit}
              onChange={(value) => {
                setLimit(value);
                mutation.reset();
              }}
              currency={currency}
              error={hasSubmitted ? errors['limit'] : undefined}
            />
            <FleetCardChargeScopeField
              idPrefix="fleet-card"
              fleetId={fleetId}
              scope={scope}
              onScopeChange={(value) => {
                setScope(value);
                setScopeChosen(true);
                mutation.reset();
              }}
              siteIds={siteIds}
              onSiteIdsChange={(ids) => {
                setSiteIds(ids);
                mutation.reset();
              }}
              error={hasSubmitted ? errors['sites'] : undefined}
            />
            <FleetCardUsageLimitFields
              idPrefix="fleet-card"
              values={usage}
              onChange={(field, value) => {
                setUsage((prev) => ({ ...prev, [field]: value }));
                mutation.reset();
              }}
              invalid={hasSubmitted ? usageLimits.invalid : []}
            />
          </DialogBody>
          {mutation.isError && !valueRefused && !known && <SaveError error={mutation.error} />}
          <DialogFooter>
            <CancelButton onClick={onClose} />
            <CreateButton
              access={['fleets:read', 'fleetCards:write']}
              type="submit"
              label={t('fleets.cards.addCard')}
              pending={mutation.isPending}
              disabled={mutation.isPending}
            />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

function FleetCardEditDialog({
  fleetId,
  card,
  onClose,
}: {
  fleetId: string;
  card: FleetCard;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const isFleetUser = useIsFleetUser();
  const lock = fleetCardActiveLock(card, isFleetUser);
  const [label, setLabel] = useState(card.label ?? '');
  const [member, setMember] = useState<FleetMemberSelection | null>(cardMember(card));
  const [isActive, setIsActive] = useState(card.isActive);
  const [limit, setLimit] = useState(monthlyLimitInput(card.monthlyLimitCents));
  const [scope, setScope] = useState<FleetCardChargeScope>(card.chargeScope);
  const [siteIds, setSiteIds] = useState<string[]>(card.chargeSiteIds);
  const [usage, setUsage] = useState<CardUsageLimitInputs>(cardUsageInputs(card));
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const currency = useCompanyCurrency().currency ?? '';
  const limitCents = parseMonthlyLimitInput(limit);
  const limitError = limitCents === 'invalid' ? t('fleets.cards.monthlyLimit.invalid') : undefined;
  const usageLimits = parseUsageLimits(usage);
  const sitesError = chargeSitesValid(scope, siteIds)
    ? undefined
    : t('fleets.cards.chargeScope.sitesRequired');

  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch(`/v1/fleets/${fleetId}/cards/${card.id}`, body),
    onSuccess: () => {
      savedToast();
      onClose();
    },
    // Also after a refusal: another person may have changed the RFID card.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'cards'] }),
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (limitCents === 'invalid' || sitesError != null || usageLimits.invalid.length > 0) return;
    const body: Record<string, unknown> = {};
    if (limitCents !== card.monthlyLimitCents) body['monthlyLimitCents'] = limitCents;
    if (scope !== card.chargeScope) body['chargeScope'] = scope;
    if (scope === 'sites') {
      if (scope !== card.chargeScope || !isSameSiteSet(siteIds, card.chargeSiteIds)) {
        body['chargeScope'] = scope;
        body['chargeSiteIds'] = siteIds;
      }
    }
    for (const { field } of CARD_USAGE_LIMIT_FIELDS) {
      if (usageLimits.values[field] !== card[field]) body[field] = usageLimits.values[field];
    }
    const nextLabel = label.trim() === '' ? null : label.trim();
    if (nextLabel !== card.label) body['label'] = nextLabel;
    const nextDriver = member?.id ?? null;
    if (nextDriver !== (card.driver?.id ?? null)) body['driverId'] = nextDriver;
    if (lock == null && isActive !== card.isActive) body['isActive'] = isActive;
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    mutation.mutate(body);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fleets.cards.editCard')}</DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit} noValidate>
          <DialogBody className="grid gap-4">
            <DescriptionList layout="rows">
              <DescriptionItem label={t('fleets.cards.value')} valueClassName="font-medium">
                {card.idToken}
              </DescriptionItem>
              <DescriptionItem
                label={t('tokens.type')}
                valueClassName="font-medium"
                valueTestId="fleet-card-edit-type"
              >
                {fleetCardTypeLabel(card.tokenType, isFleetUser, t)}
              </DescriptionItem>
            </DescriptionList>
            <FormField id="fleet-card-edit-label" label={t('tokens.label')}>
              <Input
                id="fleet-card-edit-label"
                value={label}
                onChange={(e) => {
                  setLabel(e.target.value);
                  mutation.reset();
                }}
              />
            </FormField>
            <FormField id="fleet-card-edit-member" label={t('fleets.cards.member')}>
              <FleetMemberCombobox
                id="fleet-card-edit-member"
                fleetId={fleetId}
                value={member}
                onSelect={(value) => {
                  setMember(value);
                  mutation.reset();
                }}
              />
            </FormField>
            <div className="grid gap-1">
              <CheckboxField
                id="fleet-card-edit-active"
                label={t('fleets.cards.active')}
                help={
                  lock === 'deactivated'
                    ? t('fleets.cards.lockedDeactivated')
                    : lock === 'blockedByOperator'
                      ? t('fleets.cards.lockedByOperator')
                      : `${t('fleets.cards.activeHint')} ${runningSessionText(t, isFleetUser)}`
                }
                helpId="fleet-card-edit-active-hint"
                checked={isActive}
                disabled={lock != null}
                onChange={(e) => {
                  setIsActive(e.target.checked);
                  mutation.reset();
                }}
              />
            </div>
            <FleetCardMonthlyLimitField
              id="fleet-card-edit-limit"
              value={limit}
              onChange={(value) => {
                setLimit(value);
                mutation.reset();
              }}
              currency={currency}
              error={hasSubmitted ? limitError : undefined}
            />
            <p className="text-sm">
              <span className="text-muted-foreground">
                {t('fleets.cards.monthlyLimit.thisMonth')}:{' '}
              </span>
              <FleetCardMonthSpend
                spentCents={card.monthSpentCents}
                limitCents={card.monthlyLimitCents}
                currency={currency}
              />
            </p>
            <FleetCardChargeScopeField
              idPrefix="fleet-card-edit"
              fleetId={fleetId}
              scope={scope}
              onScopeChange={(value) => {
                setScope(value);
                mutation.reset();
              }}
              siteIds={siteIds}
              onSiteIdsChange={(ids) => {
                setSiteIds(ids);
                mutation.reset();
              }}
              error={hasSubmitted ? sitesError : undefined}
            />
            <FleetCardUsageLimitFields
              idPrefix="fleet-card-edit"
              values={usage}
              onChange={(field, value) => {
                setUsage((prev) => ({ ...prev, [field]: value }));
                mutation.reset();
              }}
              invalid={hasSubmitted ? usageLimits.invalid : []}
            />
          </DialogBody>
          {mutation.isError && (
            <SaveError error={mutation.error}>
              {isCardGone(mutation.error) ? t('fleets.cards.gone') : undefined}
            </SaveError>
          )}
          <DialogFooter>
            <CancelButton onClick={onClose} />
            <SaveButton
              access={['fleets:read', 'fleetCards:write']}
              isPending={mutation.isPending}
            />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
