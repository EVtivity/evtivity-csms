// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Checkbox } from '@/components/ui/checkbox';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CodeBlock } from '@/components/ai/CodeBlock';
import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import type { TFunction } from 'i18next';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { LoadAllocationStrategy, LoadLimitMethod } from '@evtivity/load-rules/load-allocation';
import { Button } from '@/components/ui/button';
import { DisclosureButton } from '@/components/ui/disclosure-button';
import { CreateButton } from '@/components/create-button';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Pagination } from '@/components/ui/pagination';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { api } from '@/lib/api';
import { FieldLabel } from './FieldHint';
import { PanelTree } from './PanelTree';
import { InfrastructureDetail, type InfrastructureSelection } from './InfrastructureDetail';
import { PanelForm } from './PanelForm';
import { TransformerForm } from './TransformerForm';
import { EnergyAssetsCard } from './EnergyAssetsCard';
import {
  asList,
  energyAssetsQueryKey,
  transformersQueryKey,
  type EnergyAssetItem,
  type TransformerItem,
} from './load-management-types';
import { useHasPermission } from '@/lib/auth';
import { TabPanel } from '@/components/ui/tab-panel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTab } from '@/hooks/use-tab';
import {
  DEFAULT_LOAD_MANAGEMENT_TAB,
  LOAD_MANAGEMENT_TABS,
  resolveLoadManagementTab,
  type LoadManagementTab,
} from './load-management-tabs';
import { UnboundBreachAlert, type UnboundBreachStation } from './UnboundBreachAlert';
import { AboveLimitAlert } from './AboveLimitAlert';
import { UnitRatingNotice, type UnitWithoutRatings } from './UnitRatingNotice';
import { SafetyMarginAlert } from './SafetyMarginAlert';
import { nodesWithoutLimit } from './safety-margin';
import { StationLiveView, type LiveSession } from './StationLiveView';
import { SiteSimulationCard } from './SiteSimulationCard';
import type { EvseLimitView } from './evse-limit-text';
import { stationMaxProfileName } from './limit-method-label';
import { formatNumber } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { getErrorMessage } from '@/lib/error-message';
import { allocationReplyText } from './allocation-chart-data';
import { FormulaFigure, FormulaHint, FormulaLabel } from './FormulaLabel';
import {
  historyAvailableFormula,
  historyDrawFormula,
  historyLimitFormula,
  historySiteLimitFormula,
  historyStationTotalFormula,
} from './allocation-history-formulas';
import { siteChargingPlanKey } from '@/components/fleet/departure-types';
import { ViewIconButton } from '@/components/view-icon-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

// ApexCharts stays out of the site page chunk until the chart shows.
const AllocationChart = lazy(() =>
  import('./AllocationChart').then((m) => ({ default: m.AllocationChart })),
);

interface CircuitStation {
  id: string;
  stationId: string;
  currentDrawKw: number;
  allocatedLimitKw: number | null;
  maxPowerKw: number;
  isOnline: boolean;
  hasActiveSession: boolean;
}

interface UnmanagedLoad {
  id: number;
  name: string;
  estimatedDrawKw: number;
}

interface CircuitStatus {
  id: string;
  name: string;
  breakerRatingAmps: number;
  maxContinuousKw: number;
  currentDrawKw: number;
  availableKw: number;
  stations: CircuitStation[];
  unmanagedLoads: UnmanagedLoad[];
}

interface PhaseLoadData {
  L1: number;
  L2: number;
  L3: number;
}

interface PanelStatus {
  type?: 'panel' | 'circuit' | 'transformer';
  transformerKind?: 'service' | 'step_down';
  supplyCreditKw?: number;
  id: string;
  name: string;
  breakerRatingAmps: number;
  voltageV: number;
  phases: number;
  maxContinuousKw: number;
  safetyMarginKw: number;
  oversubscriptionRatio: number;
  currentDrawKw: number;
  availableKw: number;
  utilization: number;
  totalConnectedKw: number;
  phaseLoad: PhaseLoadData | null;
  perPhaseCapacityKw: number | null;
  circuits: CircuitStatus[];
  childPanels: PanelStatus[];
  unmanagedLoads: UnmanagedLoad[];
}

interface StationStatus {
  id: string;
  stationId: string;
  currentDrawKw: number;
  allocatedLimitKw: number | null;
  maxPowerKw: number;
  loadPriority: number;
  loadMinPowerKw: number | null;
  /** The station has a DC EVSE: only then can a minimum power be set. */
  minPowerApplies?: boolean;
  rateUnit: 'A' | 'W';
  /** The allocated value is power kept for the station as a fixed load, not a limit sent to it. */
  limitReserved?: boolean;
  isOnline: boolean;
  hasActiveSession: boolean;
  balancingMode?: 'station' | 'evse';
  loadLimitMethod?: LoadLimitMethod | null;
  /** An AC session with a tariff current limit that load management does not apply (pricing:read only). */
  tariffLimitsNotEnforced?: boolean;
  /** The OCPP protocol the station speaks; null while not known. */
  ocppProtocol?: string | null;
  /** What held the allocated limit this cycle. */
  allocationLimitedBy?: string | null;
  evseLimits?: EvseLimitView[];
  /** The charging sessions for the Station Live View (sessions:read only). */
  sessions?: LiveSession[];
}

interface TariffLimitItem {
  id: string;
  pricingGroupId: string;
  name: string;
  currentLimitNotEnforcedSiteIds?: string[];
}

interface LoadManagementConfig {
  strategy: LoadAllocationStrategy;
  isEnabled: boolean;
  /** Minutes before a departure the depot plan aims to finish (0 to 180). */
  departureBufferMinutes?: number;
}

const BUFFER_MAX_MINUTES = 180;
const DEFAULT_BUFFER_MINUTES = 30;

/** The validation error of the Finish Buffer field, or null. */
export function finishBufferError(value: string): 'required' | 'range' | null {
  if (value.trim() === '') return 'required';
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > BUFFER_MAX_MINUTES) return 'range';
  return null;
}

/** The settings form of the tab. */
interface LoadManagementForm {
  strategy: LoadAllocationStrategy;
  isEnabled: boolean;
  bufferMinutes: string;
}

/** The form as the fields of the route. */
function configBody(form: LoadManagementForm) {
  return {
    strategy: form.strategy,
    isEnabled: form.isEnabled,
    departureBufferMinutes: Number(form.bufferMinutes),
  };
}

interface LoadManagementData {
  config: LoadManagementConfig | null;
  hierarchy: PanelStatus[];
  stations: StationStatus[];
  /** The installation accepts simulated battery and solar readings. */
  simulatedEnergyAssetsAllowed?: boolean;
  /** Units whose rating may not be held, because EVSEs lack the value it counts them by. */
  unitsWithoutRatings?: UnitWithoutRatings[];
  /** Nodes stations no limit bounds put over their limit (unavoidable breach). */
  unboundBreach?: {
    since: string;
    nodes: { nodeId: string; nodeName: string; nodeType: string; stationIds: string[] }[];
    /** Every station of the breach with its unconfirmed limits and their reasons. */
    stations?: UnboundBreachStation[];
  } | null;
}

interface AllocationLogRow {
  stationId: string;
  stationDbId: string | null;
  unitName: string | null;
  evseNumber: number | null;
  scope: 'station' | 'evse';
  allocatedKw: number;
  limitA: number | null;
  rateUnit: 'A' | 'W' | null;
  profileId: number | null;
  stackLevel: number | null;
  purpose: string | null;
  reason: string | null;
  reply?: 'accepted' | 'rejected' | 'not_sent' | null;
  /** Why the limit was not sent: awaiting_reading, a raise held until another car follows its lowered limit. */
  notSentCause?: 'awaiting_reading' | null;
  /** With awaiting_reading: the OCPP ids of the stations whose reading it waits for. */
  awaitingReadingFrom?: string[] | null;
}

/** The stations a group's held raises wait for a reading from, in order, each once. */
export function awaitingReadingStations(rows: readonly AllocationLogRow[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row.reply !== 'not_sent' || row.notSentCause !== 'awaiting_reading') continue;
    for (const id of row.awaitingReadingFrom ?? []) if (!out.includes(id)) out.push(id);
  }
  return out;
}

interface AllocationLogEntry {
  id: string;
  siteLimitKw: number;
  totalDrawKw: number;
  availableKw: number;
  strategy: string;
  rows: AllocationLogRow[];
  createdAt: string;
}

/** The charging profile a history row describes, as the allocation log stores it. */
function allocationProfileJson(row: AllocationLogRow): Record<string, unknown> {
  return {
    evseId: row.evseNumber ?? 0,
    chargingProfile: {
      id: row.profileId,
      stackLevel: row.stackLevel,
      chargingProfilePurpose: row.purpose,
      chargingSchedule: [
        {
          chargingRateUnit: row.rateUnit,
          chargingSchedulePeriod: [
            {
              startPeriod: 0,
              limit: row.limitA != null ? row.limitA : Math.round(row.allocatedKw * 1000),
            },
          ],
        },
      ],
    },
    reason: row.reason,
  };
}

/** The OCPP profile a history row sent, in the station's protocol: "TxDefaultProfile, Stack Level 1". */
export function historyProfileLabel(
  t: TFunction,
  row: AllocationLogRow,
  ocpp16: boolean,
): string | null {
  if (row.purpose == null) return null;
  if (row.purpose === 'ChargingStationMaxProfile' || row.purpose === 'ChargePointMaxProfile') {
    return stationMaxProfileName(ocpp16);
  }
  if (row.purpose === 'TxDefaultProfile') {
    // An unknown stack level is not shown as level 0.
    return row.stackLevel == null
      ? 'TxDefaultProfile'
      : t('loadManagement.limitMethodTxDefault', { level: row.stackLevel });
  }
  return row.purpose;
}

interface AllocationStationGroup {
  stationId: string;
  station: AllocationLogRow | null;
  evses: AllocationLogRow[];
}

/** The rows of one entry grouped per station, in the order they arrive. */
function groupAllocationRows(rows: readonly AllocationLogRow[]): AllocationStationGroup[] {
  const out: AllocationStationGroup[] = [];
  for (const row of rows) {
    let group = out[out.length - 1];
    if (group == null || group.stationId !== row.stationId) {
      group = { stationId: row.stationId, station: null, evses: [] };
      out.push(group);
    }
    if (row.scope === 'station') {
      group.station = row;
    } else {
      group.evses.push(row);
    }
  }
  return out;
}

interface LoadManagementProps {
  siteId: string;
  /** The Fleet Readiness tab shows on sites of type Depot only. */
  hasFleetReadiness?: boolean;
}

/** The chart of the Allocation tab: it loads on first open, with its own loading state. */
function AllocationChartTab({
  siteId,
  timezone,
}: {
  siteId: string;
  timezone: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Suspense fallback={<TabPanel title={t('loadManagement.chart.title')} isLoading />}>
      <AllocationChart siteId={siteId} timezone={timezone} />
    </Suspense>
  );
}

/** The label of each tab: the title of the card it holds. */
const LOAD_MANAGEMENT_TAB_LABELS = {
  infrastructure: 'loadManagement.electricalInfrastructure',
  live: 'loadManagement.tabs.live',
  energy: 'loadManagement.energyAssets',
  allocations: 'loadManagement.tabs.allocation',
} as const satisfies Record<LoadManagementTab, string>;

export function LoadManagement({
  siteId,
  hasFleetReadiness = true,
}: LoadManagementProps): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const {
    flags: { fleetChargingEnabled },
  } = useFeatureFlags();
  const [sub, setSub] = useTab(DEFAULT_LOAD_MANAGEMENT_TAB, 'sub');
  const activeTab = resolveLoadManagementTab(sub, new URLSearchParams(window.location.search));
  // Opened tabs stay mounted (hidden), so the tree keeps its open nodes; unopened tabs load nothing.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<LoadManagementTab>>(
    () => new Set([activeTab]),
  );
  useEffect(() => {
    setVisitedTabs((prev) => (prev.has(activeTab) ? prev : new Set([...prev, activeTab])));
  }, [activeTab]);
  const showHistory = activeTab === 'allocations';
  const [viewAllocationProfile, setViewAllocationProfile] = useState<AllocationLogRow | null>(null);
  const [expandedStations, setExpandedStations] = useState<Set<string>>(new Set());

  function toggleStation(entryId: string, stationId: string): void {
    const key = `${entryId}:${stationId}`;
    setExpandedStations((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  function allocationProfileButton(
    row: AllocationLogRow,
    target: string,
  ): React.JSX.Element | null {
    if (row.profileId == null) return null;
    return (
      <ViewIconButton
        title={t('loadManagement.viewProfileFor', { target })}
        size="sm"
        onClick={() => {
          setViewAllocationProfile(row);
        }}
      />
    );
  }
  const [addPanelOpen, setAddPanelOpen] = useState(false);
  const [addTransformerOpen, setAddTransformerOpen] = useState(false);
  const [selection, setSelection] = useState<InfrastructureSelection | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  // On phones the detail sits under the tree: bring it into view when a row is picked.
  useEffect(() => {
    if (selection == null) return;
    if (typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(max-width: 1023px)').matches) return;
    detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [selection]);
  const deepLinkStationId = new URLSearchParams(window.location.search).get('station');
  useEffect(() => {
    if (deepLinkStationId != null) {
      setSelection({ kind: 'station', id: deepLinkStationId });
    }
  }, [deepLinkStationId]);
  const canWrite = useHasPermission('loadManagement:write');
  const canReadPricing = useHasPermission('pricing:read');

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['sites', siteId, 'load-management'],
    queryFn: () => api.get<LoadManagementData>(`/v1/sites/${siteId}/load-management`),
    refetchInterval: 5000,
  });

  const transformersQuery = useQuery({
    queryKey: transformersQueryKey(siteId),
    queryFn: () => api.get<TransformerItem[]>(`/v1/sites/${siteId}/transformers`),
    refetchInterval: 5000,
  });

  const energyAssetsQuery = useQuery({
    queryKey: energyAssetsQueryKey(siteId),
    queryFn: () => api.get<EnergyAssetItem[]>(`/v1/sites/${siteId}/energy-assets`),
    refetchInterval: 5000,
  });

  const { data: tariffList } = useQuery({
    queryKey: ['sites', siteId, 'load-management', 'tariff-limits'],
    queryFn: () => api.get<{ data: TariffLimitItem[] }>('/v1/pricing/tariffs'),
    enabled: canReadPricing,
  });

  const {
    page: historyPage,
    setPage: setHistoryPage,
    pageSize: historyPageSize,
    pageCount: historyPageCount,
  } = useListPage();
  const {
    data: history,
    isLoading: historyLoading,
    isLoadingError: historyError,
    refetch: refetchHistory,
  } = useQuery({
    queryKey: ['sites', siteId, 'load-management', 'history', historyPage, historyPageSize],
    queryFn: () =>
      api.get<{ data: AllocationLogEntry[]; total: number }>(
        `/v1/sites/${siteId}/load-management/history?page=${String(historyPage)}&limit=${String(historyPageSize)}`,
      ),
    enabled: showHistory,
  });
  const historyEntries = history?.data ?? [];
  const historyPages = historyPageCount(history?.total ?? 0);

  // The query reads again every 5 seconds: unsaved edits stay, also when
  // another user saved these settings meanwhile.
  const savedStrategy = data?.config?.strategy;
  const [form, setForm, takeNextLoad, base] = useLoadedValues<LoadManagementForm>(
    {
      strategy: savedStrategy ?? 'equal_share',
      isEnabled: data?.config?.isEnabled ?? false,
      bufferMinutes: String(data?.config?.departureBufferMinutes ?? DEFAULT_BUFFER_MINUTES),
    },
    undefined,
    { recordId: siteId },
  );
  const { strategy, isEnabled, bufferMinutes } = form;

  const saveMutation = useMutation({
    mutationFn: async (body: Partial<ReturnType<typeof configBody>>) => {
      const [result] = await Promise.all([
        api.put(`/v1/sites/${siteId}/load-management`, body),
        new Promise((r) => setTimeout(r, 500)),
      ]);
      return result;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
      // Fleet Readiness says whether the depot plans with Departure Aware.
      void queryClient.invalidateQueries({ queryKey: siteChargingPlanKey(siteId) });
    },
  });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (strategy === 'departure_aware' && finishBufferError(bufferMinutes) != null) return;
    // Only what was edited: a save never puts back the switch or the strategy
    // another person changed. The buffer shows with Departure Aware only.
    const { departureBufferMinutes, ...edited } = changedFields(configBody(form), configBody(base));
    saveMutation.mutate(
      {
        ...edited,
        ...(strategy === 'departure_aware' && departureBufferMinutes !== undefined
          ? { departureBufferMinutes }
          : {}),
      },
      {
        onSuccess: () => {
          takeNextLoad(form);
        },
      },
    );
  }

  function handleRefresh(): void {
    void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
  }

  if (isLoading || isError) {
    return (
      <TabPanel
        title={t('sites.loadManagement')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  const hierarchy = data?.hierarchy ?? [];
  const stations = data?.stations ?? [];
  const unitsWithoutRatings = data?.unitsWithoutRatings ?? [];
  const transformers = asList<TransformerItem>(transformersQuery.data);
  const energyAssets = asList<EnergyAssetItem>(energyAssetsQuery.data);
  const unenforcedTariffs = (tariffList?.data ?? []).filter(
    (tariff) => tariff.currentLimitNotEnforcedSiteIds?.includes(siteId) === true,
  );
  const unenforcedStations = stations.filter((s) => s.tariffLimitsNotEnforced === true);

  return (
    <div className="space-y-6">
      {/* Configuration Card */}
      <TabPanel title={t('sites.loadManagement')}>
        <form onSubmit={handleSave} noValidate className="space-y-4">
          {(unenforcedTariffs.length > 0 || unenforcedStations.length > 0) && (
            <Alert
              variant="warning"
              className="items-start"
              data-testid="tariff-limits-not-enforced"
            >
              <AlertTriangle className="mt-0.5" />
              <div>
                <AlertTitle>{t('loadManagement.tariffLimitsNotEnforcedTitle')}</AlertTitle>
                {unenforcedTariffs.length > 0 && (
                  <AlertDescription>
                    {t('loadManagement.tariffLimitsNotEnforced')}{' '}
                    {unenforcedTariffs.map((tariff, i) => (
                      <span key={tariff.id}>
                        {i > 0 && ', '}
                        <EntityLink
                          to={`/pricing/${tariff.pricingGroupId}/tariffs/${tariff.id}`}
                          className="font-medium underline wrap-anywhere"
                        >
                          {tariff.name}
                        </EntityLink>
                      </span>
                    ))}
                  </AlertDescription>
                )}
                {unenforcedStations.length > 0 && (
                  <AlertDescription>
                    {t('loadManagement.tariffLimitsNotEnforcedStations', {
                      stations: unenforcedStations.map((s) => s.stationId).join(', '),
                    })}
                  </AlertDescription>
                )}
              </div>
            </Alert>
          )}
          {isEnabled && (
            <Alert variant="warning" data-testid="load-management-safety-notice">
              <AlertTriangle />
              <div>
                <AlertTitle>{t('loadManagement.electricalSafetyTitle')}</AlertTitle>
                <AlertDescription>{t('loadManagement.electricalSafetyBody')}</AlertDescription>
              </div>
            </Alert>
          )}
          <div className="grid gap-2">
            <FieldLabel
              htmlFor="strategy"
              label={t('loadManagement.allocationStrategy')}
              hint={t('loadManagement.allocationStrategyHint')}
            />
            <Select
              id="strategy"
              value={strategy}
              disabled={!canWrite}
              onChange={(e) => {
                const picked = e.target.value as LoadAllocationStrategy;
                setForm((prev) => ({ ...prev, strategy: picked }));
                saveMutation.reset();
              }}
            >
              <option value="equal_share">{t('loadManagement.equalShare')}</option>
              <option value="priority_based">{t('loadManagement.priorityBased')}</option>
              {(fleetChargingEnabled || savedStrategy === 'departure_aware') && (
                <option value="departure_aware">{t('loadManagement.departureAware')}</option>
              )}
            </Select>
            {strategy === 'departure_aware' && (
              <p className="text-xs text-muted-foreground">
                {t('loadManagement.departureAwareHelp')}
                {!hasFleetReadiness && ` ${t('loadManagement.departureAwareNotDepot')}`}
              </p>
            )}
          </div>
          {strategy === 'departure_aware' && (
            <FormField
              id="lm-finish-buffer"
              label={t('loadManagement.finishBuffer')}
              help={t('loadManagement.finishBufferHelp')}
              error={
                hasSubmitted && finishBufferError(bufferMinutes) != null
                  ? finishBufferError(bufferMinutes) === 'required'
                    ? t('validation.required')
                    : t('loadManagement.finishBufferRange')
                  : undefined
              }
            >
              <Input
                id="lm-finish-buffer"
                type="number"
                inputMode="numeric"
                value={bufferMinutes}
                disabled={!canWrite}
                onChange={(e) => {
                  const minutes = e.target.value;
                  setForm((prev) => ({ ...prev, bufferMinutes: minutes }));
                  saveMutation.reset();
                }}
              />
            </FormField>
          )}
          <div className="flex justify-end items-center gap-2">
            <Checkbox
              id="lm-enabled"
              checked={isEnabled}
              disabled={!canWrite}
              onChange={(e) => {
                const enabled = e.target.checked;
                setForm((prev) => ({ ...prev, isEnabled: enabled }));
                saveMutation.reset();
              }}
            />
            <Label htmlFor="lm-enabled">{t('loadManagement.enableLoadManagement')}</Label>
          </div>
          <SaveButton access="loadManagement:write" isPending={saveMutation.isPending} />
          {saveMutation.isSuccess && <SavedMessage />}
          {saveMutation.isError && (
            <SaveError>
              {getErrorMessage(saveMutation.error, t, 'loadManagement.saveFailed')}
            </SaveError>
          )}
        </form>
      </TabPanel>

      {isEnabled && <SafetyMarginAlert nodes={nodesWithoutLimit(hierarchy)} />}
      <UnitRatingNotice units={unitsWithoutRatings} />

      <Tabs value={activeTab} onValueChange={setSub}>
        <TabsList>
          {LOAD_MANAGEMENT_TABS.map((id) => (
            <TabsTrigger key={id} value={id}>
              {t(LOAD_MANAGEMENT_TAB_LABELS[id])}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="infrastructure" keepMounted={visitedTabs.has('infrastructure')}>
          <TabPanel
            title={t('loadManagement.electricalInfrastructure')}
            bodyClassName="space-y-4"
            actions={
              canWrite ? (
                <div className="flex flex-wrap gap-2">
                  <CreateButton
                    access={canWrite}
                    label={t('loadManagement.addTransformer')}
                    variant="outline"
                    onClick={() => {
                      setAddTransformerOpen(true);
                    }}
                  />
                  <CreateButton
                    access={canWrite}
                    label={t('loadManagement.addPanel')}
                    onClick={() => {
                      setAddPanelOpen(true);
                    }}
                  />
                </div>
              ) : undefined
            }
          >
            {isEnabled && data?.unboundBreach != null && (
              <UnboundBreachAlert
                nodes={data.unboundBreach.nodes}
                stations={data.unboundBreach.stations}
              />
            )}
            {isEnabled && data != null && <AboveLimitAlert stations={data.stations} />}
            <div className="grid items-start gap-4 lg:relative lg:min-h-[60vh] lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
              <div className="min-w-0 max-h-[60vh] overflow-y-auto pr-1 lg:absolute lg:inset-y-0 lg:left-0 lg:max-h-none lg:w-[19rem]">
                <PanelTree
                  siteId={siteId}
                  hierarchy={hierarchy}
                  stations={stations}
                  transformers={transformers}
                  selection={selection}
                  onSelect={setSelection}
                  canWrite={canWrite}
                  focusStationId={new URLSearchParams(window.location.search).get('station')}
                />
              </div>
              <div ref={detailRef} className="min-w-0 scroll-mt-4 lg:col-start-2">
                <InfrastructureDetail
                  siteId={siteId}
                  selection={selection}
                  hierarchy={hierarchy}
                  stations={stations}
                  transformers={transformers}
                  canWrite={canWrite}
                  unitsWithoutRatings={unitsWithoutRatings}
                  strategy={savedStrategy}
                  onRefresh={handleRefresh}
                  onSelect={setSelection}
                />
              </div>
            </div>
          </TabPanel>
        </TabsContent>

        <TabsContent value="live" keepMounted={visitedTabs.has('live')}>
          <SiteSimulationCard siteId={siteId} />
          <StationLiveView stations={stations} strategy={savedStrategy ?? null} />
        </TabsContent>

        <TabsContent value="energy" keepMounted={visitedTabs.has('energy')}>
          <EnergyAssetsCard
            siteId={siteId}
            assets={energyAssets}
            transformers={transformers}
            panels={hierarchy}
            simulatedAllowed={data?.simulatedEnergyAssetsAllowed === true}
            canWrite={canWrite}
            isLoading={energyAssetsQuery.isLoading}
            isError={energyAssetsQuery.isLoadingError}
            onRetry={() => {
              void energyAssetsQuery.refetch();
            }}
          />
        </TabsContent>

        <TabsContent value="allocations" keepMounted={visitedTabs.has('allocations')}>
          <AllocationChartTab siteId={siteId} timezone={timezone} />
          <TabPanel
            title={t('loadManagement.allocations')}
            data-testid="allocations-history"
            isLoading={historyLoading}
            isError={historyError}
            onRetry={() => {
              void refetchHistory();
            }}
            isEmpty={historyEntries.length === 0}
            emptyMessage={t('loadManagement.noAllocations')}
          >
            {showHistory && (
              <>
                <div className="space-y-3">
                  {historyEntries.map((entry) => (
                    <div key={entry.id} className="border rounded-sm p-3 text-sm space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-muted-foreground">
                          {formatDateTime(entry.createdAt, timezone)}
                        </span>
                        <Badge variant="outline">
                          {entry.strategy === 'priority_based'
                            ? t('loadManagement.priorityBased')
                            : entry.strategy === 'departure_aware'
                              ? t('loadManagement.departureAware')
                              : t('loadManagement.equalShare')}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        <FormulaFigure
                          label={t('loadManagement.barDraw')}
                          tip={historyDrawFormula(t, entry)}
                        >
                          {formatNumber(entry.totalDrawKw, 1)} kW
                        </FormulaFigure>
                        <FormulaFigure
                          label={t('loadManagement.historyAvailableLabel')}
                          tip={historyAvailableFormula(t, entry)}
                        >
                          {formatNumber(entry.availableKw, 1)} kW
                        </FormulaFigure>
                        <FormulaFigure
                          label={t('loadManagement.historySiteLimitLabel')}
                          tip={historySiteLimitFormula(t, entry)}
                        >
                          {formatNumber(entry.siteLimitKw, 1)} kW
                        </FormulaFigure>
                      </div>
                      <div className="space-y-1.5 pt-1">
                        {groupAllocationRows(entry.rows).map((group) => {
                          const key = `${entry.id}:${group.stationId}`;
                          const collapsed = !expandedStations.has(key);
                          const total =
                            group.station != null
                              ? group.station.allocatedKw
                              : group.evses.reduce((sum, row) => sum + row.allocatedKw, 0);
                          const collapsible = group.evses.length > 0;
                          const ocpp16 =
                            stations.find((st) => st.stationId === group.stationId)
                              ?.ocppProtocol === 'ocpp1.6';
                          const name = (
                            <span className="min-w-0 truncate font-medium">{group.stationId}</span>
                          );
                          const waitingFor = awaitingReadingStations([
                            ...(group.station != null ? [group.station] : []),
                            ...group.evses,
                          ]);
                          const groupTip =
                            group.station != null
                              ? historyLimitFormula(t, group.station)
                              : historyStationTotalFormula(
                                  t,
                                  group.evses.map((row) => row.allocatedKw),
                                );
                          return (
                            <div key={key} className="rounded-sm border">
                              <div className="flex min-w-0 items-center justify-between gap-2 pr-2">
                                <span className="flex min-w-0 flex-1 items-center gap-1">
                                  {collapsible ? (
                                    <DisclosureButton
                                      open={!collapsed}
                                      onOpenChange={() => {
                                        toggleStation(entry.id, group.stationId);
                                      }}
                                      className="min-w-0 gap-1"
                                    >
                                      {name}
                                    </DisclosureButton>
                                  ) : (
                                    <span className="flex min-w-0 items-center px-2 py-1">
                                      {name}
                                    </span>
                                  )}
                                  <FormulaHint name={group.stationId} tip={groupTip} />
                                </span>
                                <span className="flex shrink-0 items-center gap-1 tabular-nums">
                                  {formatNumber(total, 1)} kW
                                  {collapsed && group.station != null
                                    ? allocationProfileButton(group.station, group.stationId)
                                    : null}
                                </span>
                              </div>
                              {waitingFor.length > 0 && (
                                <p
                                  className="px-3 pb-1 text-xs text-muted-foreground"
                                  data-testid={`allocation-not-sent-${group.stationId}`}
                                >
                                  {allocationReplyText(t, {
                                    reply: 'not_sent',
                                    awaitingReadingFrom: waitingFor,
                                  })}
                                </p>
                              )}
                              {!collapsed && (
                                <div className="space-y-1 border-t px-2 py-1.5">
                                  {group.station != null && (
                                    <div className="flex min-w-0 items-center justify-between gap-2 px-2 py-1">
                                      <FormulaLabel
                                        className="min-w-0 wrap-anywhere text-muted-foreground"
                                        label={
                                          historyProfileLabel(t, group.station, ocpp16) ??
                                          t('loadManagement.stationLimit')
                                        }
                                        tip={historyLimitFormula(t, group.station)}
                                      />
                                      <span className="flex shrink-0 items-center gap-1 tabular-nums">
                                        {formatNumber(group.station.allocatedKw, 1)} kW
                                        {allocationProfileButton(group.station, group.stationId)}
                                      </span>
                                    </div>
                                  )}
                                  {group.evses.map((row, index) => {
                                    const evseName = `${t('loadManagement.evse')} ${
                                      row.evseNumber != null
                                        ? String(row.evseNumber)
                                        : t('common.na')
                                    }`;
                                    const profile = historyProfileLabel(t, row, ocpp16);
                                    return (
                                      <div
                                        key={`${group.stationId}-${String(row.evseNumber ?? '')}`}
                                      >
                                        {(row.unitName ?? null) !==
                                          (group.evses[index - 1]?.unitName ?? null) && (
                                          <p className="pt-1 text-xs font-medium text-muted-foreground">
                                            {row.unitName}
                                          </p>
                                        )}
                                        <div className="ml-4 flex min-w-0 items-center justify-between gap-2 rounded-sm px-2 py-1 hover:bg-muted">
                                          <FormulaLabel
                                            className="min-w-0 wrap-anywhere"
                                            name={evseName}
                                            label={
                                              <span>
                                                <span>{evseName}</span>
                                                {profile != null && (
                                                  <span className="text-muted-foreground">
                                                    {' '}
                                                    · {profile}
                                                  </span>
                                                )}
                                              </span>
                                            }
                                            tip={historyLimitFormula(t, row)}
                                          />
                                          <span className="flex shrink-0 items-center gap-1 tabular-nums">
                                            {row.limitA != null
                                              ? `${formatNumber(row.limitA, 1)} A`
                                              : `${formatNumber(row.allocatedKw, 1)} kW`}
                                            {allocationProfileButton(
                                              row,
                                              `${group.stationId} ${evseName}`,
                                            )}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <Pagination
                  page={historyPage}
                  totalPages={historyPages}
                  onPageChange={setHistoryPage}
                />
              </>
            )}
          </TabPanel>
        </TabsContent>
      </Tabs>

      <Dialog
        open={viewAllocationProfile != null}
        onOpenChange={(open) => {
          if (!open) setViewAllocationProfile(null);
        }}
      >
        <DialogContent className="max-w-[95vw] md:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('stations.chargingProfileDetails')}</DialogTitle>
          </DialogHeader>
          {viewAllocationProfile != null && (
            <div className="min-w-0">
              <CodeBlock
                code={JSON.stringify(allocationProfileJson(viewAllocationProfile), null, 2)}
                language="JSON"
                bounded
              />
            </div>
          )}
          <DialogFooter>
            <Button
              onClick={() => {
                setViewAllocationProfile(null);
              }}
            >
              {t('common.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {canWrite && (
        <>
          <PanelForm
            siteId={siteId}
            panels={hierarchy}
            transformers={transformers}
            open={addPanelOpen}
            onClose={() => {
              setAddPanelOpen(false);
            }}
            onSaved={handleRefresh}
          />
          <TransformerForm
            siteId={siteId}
            panels={hierarchy}
            open={addTransformerOpen}
            onClose={() => {
              setAddTransformerOpen(false);
            }}
            onSaved={() => {
              void queryClient.invalidateQueries({ queryKey: ['sites', siteId] });
            }}
          />
        </>
      )}
    </div>
  );
}
