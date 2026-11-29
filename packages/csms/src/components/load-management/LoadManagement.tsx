// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Checkbox } from '@/components/ui/checkbox';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { lazy, Suspense, useState, useEffect } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { LoadAllocationStrategy, LoadLimitMethod } from '@evtivity/lib/load-allocation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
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
import { EmptyState, LoadingState } from '@/components/ui/content-state';
import { formatNumber } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { getErrorMessage } from '@/lib/error-message';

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
  rateUnit: 'A' | 'W';
  /** The allocated value is power kept for the station as a fixed load, not a limit sent to it. */
  limitReserved?: boolean;
  /** Charging with no limit load management can confirm: managed when its sessions end. */
  heldUntilSessionsEnd?: boolean;
  isOnline: boolean;
  hasActiveSession: boolean;
  balancingMode?: 'station' | 'evse';
  evseLimitsRefusedAt?: string | null;
  loadLimitMethod?: LoadLimitMethod | null;
  /** An AC session with a tariff current limit that load management does not apply (pricing:read only). */
  tariffLimitsNotEnforced?: boolean;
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

interface LoadManagementData {
  config: LoadManagementConfig | null;
  hierarchy: PanelStatus[];
  stations: StationStatus[];
  /** The installation accepts simulated battery and solar readings. */
  simulatedEnergyAssetsAllowed?: boolean;
  /** Nodes stations no limit bounds put over their limit (unavoidable breach). */
  unboundBreach?: {
    since: string;
    nodes: { nodeId: string; nodeName: string; nodeType: string; stationIds: string[] }[];
  } | null;
}

interface AllocationLogEntry {
  id: number;
  siteLimitKw: number;
  totalDrawKw: number;
  availableKw: number;
  strategy: string;
  allocations: Array<{ stationId: string; allocatedKw: number; currentDrawKw: number }>;
  createdAt: string;
}

interface LoadManagementProps {
  siteId: string;
}

export function LoadManagement({ siteId }: LoadManagementProps): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [strategy, setStrategy] = useState<LoadAllocationStrategy>('equal_share');
  const [isEnabled, setIsEnabled] = useState(false);
  const [bufferMinutes, setBufferMinutes] = useState(String(DEFAULT_BUFFER_MINUTES));
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const {
    flags: { fleetChargingEnabled },
  } = useFeatureFlags();
  const [showHistory, setShowHistory] = useState(false);
  const [addPanelOpen, setAddPanelOpen] = useState(false);
  const [addTransformerOpen, setAddTransformerOpen] = useState(false);
  const [selection, setSelection] = useState<InfrastructureSelection | null>(null);
  const deepLinkStationId = new URLSearchParams(window.location.search).get('station');
  useEffect(() => {
    if (deepLinkStationId != null) {
      setSelection({ kind: 'station', id: deepLinkStationId });
    }
  }, [deepLinkStationId]);
  const canWrite = useHasPermission('loadManagement:write');
  const canReadPricing = useHasPermission('pricing:read');

  const { data, isLoading, isError, refetch } = useQuery({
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

  const [historyPage, setHistoryPage] = useState(1);
  const { data: history } = useQuery({
    queryKey: ['sites', siteId, 'load-management', 'history', historyPage],
    queryFn: () =>
      api.get<{ data: AllocationLogEntry[]; total: number }>(
        `/v1/sites/${siteId}/load-management/history?page=${String(historyPage)}&limit=20`,
      ),
    enabled: showHistory,
  });
  const historyEntries = history?.data ?? [];
  const historyPages = Math.ceil((history?.total ?? 0) / 20);

  // Sync the form only when the saved values change: the query refetches every
  // 5 seconds with a new config object, which reset unsaved edits.
  const savedStrategy = data?.config?.strategy;
  const savedIsEnabled = data?.config?.isEnabled;
  const savedBuffer = data?.config?.departureBufferMinutes;
  useEffect(() => {
    if (savedStrategy != null) setStrategy(savedStrategy);
    if (savedIsEnabled != null) setIsEnabled(savedIsEnabled);
    if (savedBuffer != null) setBufferMinutes(String(savedBuffer));
  }, [savedStrategy, savedIsEnabled, savedBuffer]);

  const saveMutation = useMutation({
    mutationFn: async (body: {
      strategy: string;
      isEnabled: boolean;
      departureBufferMinutes?: number;
    }) => {
      const [result] = await Promise.all([
        api.put(`/v1/sites/${siteId}/load-management`, body),
        new Promise((r) => setTimeout(r, 500)),
      ]);
      return result;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
    },
  });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (strategy === 'departure_aware' && finishBufferError(bufferMinutes) != null) return;
    saveMutation.mutate({
      strategy,
      isEnabled,
      ...(strategy === 'departure_aware' ? { departureBufferMinutes: Number(bufferMinutes) } : {}),
    });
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
  const transformers = asList<TransformerItem>(transformersQuery.data);
  const energyAssets = asList<EnergyAssetItem>(energyAssetsQuery.data);
  const unenforcedTariffs = (tariffList?.data ?? []).filter(
    (tariff) => tariff.currentLimitNotEnforcedSiteIds?.includes(siteId) === true,
  );
  const unenforcedStations = stations.filter((s) => s.tariffLimitsNotEnforced === true);
  const heldStations = stations.filter((s) => s.heldUntilSessionsEnd === true);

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
                        <Link
                          to={`/pricing/${tariff.pricingGroupId}/tariffs/${tariff.id}`}
                          className="font-medium underline wrap-anywhere"
                        >
                          {tariff.name}
                        </Link>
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
          {isEnabled && data?.unboundBreach != null && (
            <Alert variant="destructive" className="items-start" data-testid="unbound-breach">
              <AlertCircle className="mt-0.5" />
              <div>
                <AlertTitle>{t('loadManagement.unboundBreachTitle')}</AlertTitle>
                {data.unboundBreach.nodes.map((n) => (
                  <AlertDescription key={n.nodeId}>
                    {t('loadManagement.unboundBreachNode', {
                      node: n.nodeName,
                      stations: n.stationIds.join(', '),
                    })}
                  </AlertDescription>
                ))}
                <AlertDescription>{t('loadManagement.unboundBreachBody')}</AlertDescription>
              </div>
            </Alert>
          )}
          {isEnabled && heldStations.length > 0 && (
            <Alert variant="warning" className="items-start" data-testid="held-charging-stations">
              <AlertTriangle className="mt-0.5" />
              <div>
                <AlertTitle>
                  {t('loadManagement.heldStationsTitle', { count: heldStations.length })}
                </AlertTitle>
                <AlertDescription>
                  {t('loadManagement.heldStations', {
                    stations: heldStations.map((s) => s.stationId).join(', '),
                  })}
                </AlertDescription>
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
              onChange={(e) => {
                setStrategy(e.target.value as LoadAllocationStrategy);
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
              </p>
            )}
          </div>
          {strategy === 'departure_aware' && (
            <div className="grid gap-2">
              <Label htmlFor="lm-finish-buffer">{t('loadManagement.finishBuffer')}</Label>
              <Input
                id="lm-finish-buffer"
                type="number"
                inputMode="numeric"
                value={bufferMinutes}
                onChange={(e) => {
                  setBufferMinutes(e.target.value);
                  saveMutation.reset();
                }}
                className={
                  hasSubmitted && finishBufferError(bufferMinutes) != null
                    ? 'border-destructive'
                    : ''
                }
              />
              <p className="text-xs text-muted-foreground">
                {t('loadManagement.finishBufferHelp')}
              </p>
              {hasSubmitted && finishBufferError(bufferMinutes) != null && (
                <p className="text-sm text-destructive">
                  {finishBufferError(bufferMinutes) === 'required'
                    ? t('validation.required')
                    : t('loadManagement.finishBufferRange')}
                </p>
              )}
            </div>
          )}
          <div className="flex justify-end items-center gap-2">
            <Checkbox
              id="lm-enabled"
              checked={isEnabled}
              onChange={(e) => {
                setIsEnabled(e.target.checked);
                saveMutation.reset();
              }}
            />
            <Label htmlFor="lm-enabled">{t('loadManagement.enableLoadManagement')}</Label>
          </div>
          <SaveButton isPending={saveMutation.isPending} />
          {saveMutation.isSuccess && <SavedMessage />}
          {saveMutation.isError && (
            <p className="text-sm text-destructive">
              {getErrorMessage(saveMutation.error, t, 'loadManagement.saveFailed')}
            </p>
          )}
        </form>
      </TabPanel>

      {/* Electrical Infrastructure Card */}
      <TabPanel
        title={t('loadManagement.electricalInfrastructure')}
        actions={
          canWrite ? (
            <div className="flex flex-wrap gap-2">
              <CreateButton
                label={t('loadManagement.addTransformer')}
                variant="outline"
                onClick={() => {
                  setAddTransformerOpen(true);
                }}
              />
              <CreateButton
                label={t('loadManagement.addPanel')}
                onClick={() => {
                  setAddPanelOpen(true);
                }}
              />
            </div>
          ) : undefined
        }
      >
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
          <div className="min-w-0 max-h-[60vh] overflow-y-auto pr-1 lg:max-h-[calc(100vh-16rem)]">
            <PanelTree
              siteId={siteId}
              hierarchy={hierarchy}
              stations={stations}
              transformers={transformers}
              selection={selection}
              onSelect={setSelection}
              focusStationId={new URLSearchParams(window.location.search).get('station')}
            />
          </div>
          <div className="min-w-0">
            <InfrastructureDetail
              siteId={siteId}
              selection={selection}
              hierarchy={hierarchy}
              stations={stations}
              transformers={transformers}
              canWrite={canWrite}
              strategy={savedStrategy}
              onRefresh={handleRefresh}
            />
          </div>
        </div>
      </TabPanel>

      <EnergyAssetsCard
        siteId={siteId}
        assets={energyAssets}
        transformers={transformers}
        panels={hierarchy}
        simulatedAllowed={data?.simulatedEnergyAssetsAllowed === true}
        canWrite={canWrite}
        isLoading={energyAssetsQuery.isLoading}
        isError={energyAssetsQuery.isError}
        onRetry={() => {
          void energyAssetsQuery.refetch();
        }}
      />

      <Suspense fallback={<LoadingState />}>
        <AllocationChart siteId={siteId} timezone={timezone} />
      </Suspense>

      {/* Allocations Card */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>{t('loadManagement.allocations')}</CardTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setShowHistory(!showHistory);
            }}
          >
            {showHistory ? t('loadManagement.hide') : t('loadManagement.show')}
          </Button>
        </CardHeader>
        {showHistory && (
          <CardContent>
            {historyEntries.length > 0 ? (
              <div className="space-y-3">
                {historyEntries.map((entry) => (
                  <div key={entry.id} className="border rounded-sm p-3 text-sm space-y-1">
                    <div className="flex justify-between">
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
                      <span>
                        {t('loadManagement.historyDraw', {
                          kw: formatNumber(entry.totalDrawKw, 1),
                        })}
                      </span>
                      <span>
                        {t('loadManagement.historyAvailable', {
                          kw: formatNumber(entry.availableKw, 1),
                        })}
                      </span>
                      <span>
                        {t('loadManagement.historyLimit', {
                          kw: formatNumber(entry.siteLimitKw, 1),
                        })}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {(entry.allocations as Array<{ stationId: string; allocatedKw: number }>)
                        .map((a) => `${a.stationId}: ${formatNumber(a.allocatedKw, 1)} kW`)
                        .join(' | ')}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState>{t('loadManagement.noAllocations')}</EmptyState>
            )}
            <Pagination
              page={historyPage}
              totalPages={historyPages}
              onPageChange={setHistoryPage}
            />
          </CardContent>
        )}
      </Card>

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
