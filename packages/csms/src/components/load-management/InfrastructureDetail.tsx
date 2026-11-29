// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lazy, Suspense, useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import {
  allowedLoadLimitMethods,
  evseDefaultsOnly,
  isEvseDefaultsMethod,
  isLoadLimitMethod,
  type LoadAllocationStrategy,
  type LoadLimitMethod,
} from '@evtivity/lib/load-allocation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { StartButton } from '@/components/start-button';
import { HintedLabel } from './FieldHint';
import { EmptyState } from '@/components/ui/content-state';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatNumber, formatNumberUpTo } from '@/lib/formatting';
import { PowerBar } from './PowerBar';
import { PanelForm } from './PanelForm';
import { CircuitForm } from './CircuitForm';
import { UnmanagedLoadForm } from './UnmanagedLoadForm';
import { AssignStationDialog } from './AssignStationDialog';
import { TransformerForm } from './TransformerForm';
import { METHOD_STATUS_VARIANT } from '@/components/station/limit-check/limit-check-types';
import {
  stationOnEvseDefaults,
  type BalancingMode,
  type CircuitStationStatus,
} from './CircuitStationTable';
import { unitBudgetsQueryKey, type UnitBudgetUnit } from './StationUnitBudgetRows';
import { StationEvseLimitsRow } from './StationEvseLimitsRow';
import { UnitBudgetDialog } from './UnitBudgetDialog';
import { evseLimitValueText, unitDefaultsTotalText } from './evse-limit-text';
import {
  formatKva,
  supplyStateKey,
  supplyStateVariant,
  type InfrastructureSelection,
  type NodeEnergyAsset,
  type TransformerItem,
} from './load-management-types';

export type { InfrastructureSelection } from './load-management-types';

const LimitCheckDialog = lazy(async () => {
  const m = await import('@/components/station/limit-check/LimitCheckDialog');
  return { default: m.LimitCheckDialog };
});

const PRIORITIES = Array.from({ length: 10 }, (_, i) => i + 1);
const DEFAULT_PRIORITY = 5;
const MIN_POWER_MAX_KW = 1000;

interface DetailUnmanaged {
  id: number;
  name: string;
  estimatedDrawKw: number;
}

interface DetailCircuit {
  id: string;
  name: string;
  breakerRatingAmps: number;
  maxContinuousKw: number;
  currentDrawKw: number;
  availableKw: number;
  phaseConnections?: string | null;
  voltageV?: number | null;
  phaseRotation?: string | null;
  unmanagedLoads: DetailUnmanaged[];
  stations: CircuitStationStatus[];
}

/** A node of the load management hierarchy (transformer, panel or circuit tree). */
export interface DetailNode {
  type?: 'panel' | 'circuit' | 'transformer';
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
  phaseConnections?: string | null;
  supplyCreditKw?: number;
  phaseLoad: { L1: number; L2: number; L3: number } | null;
  perPhaseCapacityKw: number | null;
  energyAssets?: NodeEnergyAsset[];
  circuits: DetailCircuit[];
  childPanels: DetailNode[];
  unmanagedLoads: DetailUnmanaged[];
}

function findNode(nodes: DetailNode[], id: string): DetailNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNode(node.childPanels, id);
    if (found != null) return found;
  }
  return null;
}

function findCircuit(nodes: DetailNode[], id: string): DetailCircuit | null {
  for (const node of nodes) {
    const circuit = node.circuits.find((c) => c.id === id);
    if (circuit != null) return circuit;
    const found = findCircuit(node.childPanels, id);
    if (found != null) return found;
  }
  return null;
}

function findCircuitPanel(node: DetailNode, circuitId: string): DetailNode | null {
  if (node.circuits.some((c) => c.id === circuitId)) return node;
  for (const child of node.childPanels) {
    const found = findCircuitPanel(child, circuitId);
    if (found != null) return found;
  }
  return null;
}

function findUnmanaged(nodes: DetailNode[], id: string): DetailUnmanaged | null {
  for (const node of nodes) {
    const direct = node.unmanagedLoads.find((l) => String(l.id) === id);
    if (direct != null) return direct;
    for (const circuit of node.circuits) {
      const onCircuit = circuit.unmanagedLoads.find((l) => String(l.id) === id);
      if (onCircuit != null) return onCircuit;
    }
    const nested = findUnmanaged(node.childPanels, id);
    if (nested != null) return nested;
  }
  return null;
}

function isBalancingMode(value: string): value is BalancingMode {
  return value === 'station' || value === 'evse';
}

/** The allocation of a node or station, full width, bar only. */
function AllocationBar({
  currentKw,
  limitKw,
}: {
  currentKw: number;
  limitKw: number;
}): React.JSX.Element {
  return <PowerBar currentKw={currentKw} limitKw={limitKw} maxKw={limitKw} />;
}

/** The draw merged into a capacity value: "213.8 kW · draw 0.0 kW (0%)". */
function capacityValue(
  t: TFunction,
  node: {
    currentDrawKw: number;
    maxContinuousKw: number;
  },
): string {
  const percent =
    node.maxContinuousKw > 0 ? Math.round((node.currentDrawKw / node.maxContinuousKw) * 100) : 0;
  return `${formatNumber(node.maxContinuousKw, 1)} kW · ${t('loadManagement.capacityDraw', {
    kw: formatNumber(node.currentDrawKw, 1),
    percent: String(percent),
  })}`;
}

/** The load bars of a panel or transformer: per phase for three-phase, plus the credit. */
function NodeLoadBars({ node }: { node: DetailNode }): React.JSX.Element {
  const { t } = useTranslation();
  const creditKw = node.supplyCreditKw ?? 0;
  const total = (
    <PowerBar
      currentKw={node.currentDrawKw}
      limitKw={node.maxContinuousKw - node.safetyMarginKw}
      maxKw={node.maxContinuousKw}
      creditKw={creditKw}
    />
  );
  const phaseLoad = node.phaseLoad;
  const perPhase = node.perPhaseCapacityKw;
  if (node.phases === 3 && phaseLoad != null && perPhase != null) {
    return (
      <div className="space-y-1">
        {creditKw > 0 && total}
        <p className="text-xs text-muted-foreground">{t('loadManagement.perPhaseUtilization')}</p>
        {(['L1', 'L2', 'L3'] as const).map((phase) => (
          <PowerBar
            key={phase}
            currentKw={phaseLoad[phase]}
            limitKw={perPhase}
            maxKw={perPhase}
            label={phase}
          />
        ))}
      </div>
    );
  }
  return total;
}

/** The batteries and solar arrays connected at a node, with their supply state. */
function NodeAssets({ assets }: { assets: NodeEnergyAsset[] }): React.JSX.Element | null {
  const { t } = useTranslation();
  if (assets.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {assets.map((asset) => (
        <Badge
          key={asset.id}
          variant={supplyStateVariant(asset.supply.state)}
          title={t(supplyStateKey(asset.supply.state))}
        >
          {asset.name}
        </Badge>
      ))}
    </div>
  );
}

function FactRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="w-32 shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="text-sm">{children}</span>
    </div>
  );
}

/** One label over value pair of the two-column fact grid. */
function FactPair({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="text-sm">{children}</div>
    </div>
  );
}

/** The facts of a transformer in two columns, plus its load bars and assets. */
function TransformerFacts({
  transformer,
  node,
}: {
  transformer: TransformerItem;
  node: DetailNode | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindTransformer')}</FactPair>
        <FactPair label={t('loadManagement.transformerKind')}>
          {transformer.kind === 'step_down'
            ? t('loadManagement.kindStepDown')
            : t('loadManagement.kindService')}
        </FactPair>
        <FactPair label={t('loadManagement.ratedKva')}>
          {transformer.ratedKva != null ? (
            formatKva(transformer.ratedKva)
          ) : (
            <Badge variant="warning">{t('loadManagement.ratedKvaUnknown')}</Badge>
          )}
        </FactPair>
        <FactPair label={t('loadManagement.powerFactor')}>
          {formatNumber(transformer.powerFactor, 2)}
        </FactPair>
        <FactPair label={t('loadManagement.loadingLimit')}>
          {transformer.loadingLimitPercent}%
        </FactPair>
        <FactPair label={t('loadManagement.phases')}>{transformer.phases}</FactPair>
        {transformer.secondaryVoltageV != null && (
          <FactPair label={t('loadManagement.voltage')}>{transformer.secondaryVoltageV}V</FactPair>
        )}
      </div>
      {node != null && (
        <>
          <FactRow label={t('loadManagement.capacity')}>{capacityValue(t, node)}</FactRow>
          <AllocationBar currentKw={node.currentDrawKw} limitKw={node.maxContinuousKw} />
          <NodeLoadBars node={node} />
          <NodeAssets assets={node.energyAssets ?? []} />
        </>
      )}
    </>
  );
}

/** The facts of a panel, plus its load bars, assets and its circuits. */
function PanelFacts({ node }: { node: DetailNode }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindPanel')}</FactPair>
        <FactPair label={t('loadManagement.breakerRating')}>{node.breakerRatingAmps}A</FactPair>
        <FactPair label={t('loadManagement.voltage')}>{node.voltageV}V</FactPair>
        <FactPair label={t('loadManagement.phases')}>{node.phases}</FactPair>
      </div>
      <FactRow label={t('loadManagement.capacity')}>
        {capacityValue(t, node)}
        {node.totalConnectedKw > node.maxContinuousKw && (
          <Badge variant="warning" className="ml-2">
            {t('loadManagement.oversubscribed')}{' '}
            {formatNumber(node.totalConnectedKw / node.maxContinuousKw, 2)}x
          </Badge>
        )}
      </FactRow>
      <AllocationBar currentKw={node.currentDrawKw} limitKw={node.maxContinuousKw} />
      <NodeLoadBars node={node} />
      <NodeAssets assets={node.energyAssets ?? []} />
    </>
  );
}

/** The facts of a circuit. */
function CircuitFacts({ circuit }: { circuit: DetailCircuit }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindCircuit')}</FactPair>
        <FactPair label={t('loadManagement.breakerRating')}>{circuit.breakerRatingAmps}A</FactPair>
        {circuit.voltageV != null && (
          <FactPair label={t('loadManagement.voltage')}>{circuit.voltageV}V</FactPair>
        )}
      </div>
      <FactRow label={t('loadManagement.capacity')}>{capacityValue(t, circuit)}</FactRow>
      <AllocationBar currentKw={circuit.currentDrawKw} limitKw={circuit.maxContinuousKw} />
    </>
  );
}

/**
 * The facts of one unit box in two columns: its kind, its fuse rating and
 * phases (or its power), then the limits of its EVSEs.
 */
function UnitBody({
  station,
  unit,
}: {
  station: CircuitStationStatus;
  unit: UnitBudgetUnit;
}): React.JSX.Element {
  const { t } = useTranslation();
  const unitLimits = (station.evseLimits ?? []).filter((l) => l.unitId === unit.unitId);
  const limits = unitLimits.filter((l) => l.idle !== true);
  const idle = unitLimits.filter((l) => l.idle === true);
  const evseDefaults = stationOnEvseDefaults(station);
  const total =
    evseDefaults && unit.chargingKind !== 'mixed'
      ? unitDefaultsTotalText(unitLimits, unit.budget, t)
      : null;
  const kindText =
    unit.chargingKind === 'mixed'
      ? t('loadManagement.unitBudgetMixed')
      : unit.chargingKind === 'dc'
        ? t('loadManagement.unitBudgetKindDc')
        : t('loadManagement.unitBudgetKindAc');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindUnit')}</FactPair>
        <FactPair label={t('loadManagement.unitBudgetKind')}>{kindText}</FactPair>
        {unit.chargingKind === 'ac' && (
          <FactPair label={t('loadManagement.unitBudget')}>
            {unit.budget == null ? (
              <Badge variant="outline" data-testid="unit-budget-value">
                {t('loadManagement.unitBudgetNone')}
              </Badge>
            ) : (
              <span data-testid="unit-budget-value">
                {formatNumberUpTo(unit.budget.maxCurrentA ?? 0, 1)} A
              </span>
            )}
          </FactPair>
        )}
        {unit.chargingKind === 'ac' && unit.budget != null && (
          <FactPair label={t('loadManagement.unitBudgetPhases')}>
            <span data-testid="unit-budget-phases">{unit.budget.phases}</span>
          </FactPair>
        )}
        {unit.chargingKind === 'dc' && (
          <FactPair label={t('loadManagement.unitBudgetMaxPower')}>
            {unit.budget == null
              ? t('common.na')
              : `${formatNumberUpTo(unit.budget.maxPowerKw ?? 0, 2)} kW`}
          </FactPair>
        )}
      </div>
      {unitLimits.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('loadManagement.evse')}</TableHead>
              <TableHead>{t('loadManagement.limitUnit')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {limits.map((l) => (
              <TableRow key={l.evseNumber}>
                <TableCell>{l.evseNumber}</TableCell>
                <TableCell>{evseLimitValueText(l, t)}</TableCell>
                <TableCell />
              </TableRow>
            ))}
            {idle.map((l) => (
              <TableRow key={l.evseNumber}>
                <TableCell>{l.evseNumber}</TableCell>
                <TableCell className="text-muted-foreground">{evseLimitValueText(l, t)}</TableCell>
                <TableCell>
                  <Badge variant="outline">{t('status.idle')}</Badge>
                </TableCell>
              </TableRow>
            ))}
            {total != null && (
              <TableRow>
                <TableCell
                  colSpan={3}
                  className="text-muted-foreground"
                  data-testid="unit-budget-total"
                >
                  {total}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

/** The card of one unit box: its name, its Edit action and its facts. */
function UnitCard({
  siteId,
  station,
  unitId,
  canWrite,
}: {
  siteId: string;
  station: CircuitStationStatus;
  unitId: string;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [editOpen, setEditOpen] = useState(false);
  const unitsQuery = useQuery({
    queryKey: unitBudgetsQueryKey(siteId, station.id),
    queryFn: () =>
      api.get<{ stationId: string; defaultPhases: number | null; units: UnitBudgetUnit[] }>(
        `/v1/sites/${siteId}/stations/${station.id}/unit-budgets`,
      ),
    staleTime: 30_000,
  });
  const unit = unitsQuery.data?.units.find((u) => u.unitId === unitId);
  if (unit == null) {
    return (
      <Card>
        <CardContent className="pt-6">
          <EmptyState>{t('loadManagement.selectItem')}</EmptyState>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card data-testid="infrastructure-detail">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="min-w-0 truncate">{unit.name}</CardTitle>
        {canWrite && unit.chargingKind !== 'mixed' && (
          <Button
            variant="outline"
            onClick={() => {
              setEditOpen(true);
            }}
          >
            {t('common.edit')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <UnitBody station={station} unit={unit} />
      </CardContent>
      {editOpen && (
        <UnitBudgetDialog
          siteId={siteId}
          stationId={station.id}
          unit={unit}
          defaultPhases={unitsQuery.data?.defaultPhases ?? null}
          open
          onClose={() => {
            setEditOpen(false);
          }}
        />
      )}
    </Card>
  );
}

function MinPowerInput({
  station,
  onSave,
}: {
  station: CircuitStationStatus;
  onSave: (kw: number | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const saved = station.loadMinPowerKw != null ? String(station.loadMinPowerKw) : '';
  const [value, setValue] = useState(saved);
  useEffect(() => {
    setValue(saved);
  }, [saved]);

  function commit(): void {
    if (value === saved) return;
    const kw = value.trim() === '' ? null : Number(value);
    if (kw != null && (!Number.isFinite(kw) || kw < 0 || kw > MIN_POWER_MAX_KW)) {
      setValue(saved);
      return;
    }
    onSave(kw);
  }

  return (
    <DecimalInput
      aria-label={t('loadManagement.minPowerFor', { stationId: station.stationId })}
      value={value}
      onChange={setValue}
      onBlur={commit}
      className="w-full"
    />
  );
}

/**
 * The station detail: the allocation bar, the control rows and the unit or
 * EVSE limit rows. Remove sits in the card header; the check opens from the
 * third column of the Balancing and Limit Method row.
 */
function StationBody({
  siteId,
  station,
  strategy,
  canWrite,
  initialCheckOpen,
}: {
  siteId: string;
  station: CircuitStationStatus;
  strategy: LoadAllocationStrategy | undefined;
  canWrite: boolean;
  initialCheckOpen: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
  }

  const priorityMutation = useMutation({
    mutationFn: (loadPriority: number) =>
      api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-priority`, { loadPriority }),
    onSuccess: invalidate,
  });
  const minPowerMutation = useMutation({
    mutationFn: (loadMinPowerKw: number | null) =>
      api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-min-power`, { loadMinPowerKw }),
    onSuccess: invalidate,
  });
  const balancingMutation = useMutation({
    mutationFn: (mode: BalancingMode) =>
      api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-balancing-mode`, { mode }),
    onSuccess: invalidate,
  });
  const [pendingMethod, setPendingMethod] = useState<LoadLimitMethod | null>(null);
  const limitMethodMutation = useMutation({
    mutationFn: (method: LoadLimitMethod) =>
      api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-limit-method`, { method }),
    onSuccess: invalidate,
  });

  const [checkOpen, setCheckOpen] = useState(initialCheckOpen);
  const priority = station.loadPriority ?? DEFAULT_PRIORITY;
  const priorityEditable = canWrite && strategy === 'priority_based';
  const writeError =
    priorityMutation.error ??
    minPowerMutation.error ??
    balancingMutation.error ??
    limitMethodMutation.error;
  const limitMethod = station.loadLimitMethod ?? null;
  const balancingMode = station.balancingMode ?? 'station';
  const unitBoxBudgets = station.unitBoxBudgets === true;
  const methodChoice = { unitBoxBudgets, balancingMode };
  const defaultsOnly = evseDefaultsOnly(methodChoice);
  const methodOptions = allowedLoadLimitMethods(methodChoice).filter(
    (m) => !(limitMethod == null && m === 'station_max'),
  );
  if (limitMethod != null && !methodOptions.includes(limitMethod)) methodOptions.push(limitMethod);
  const methodLabel = (m: LoadLimitMethod | null): string =>
    m == null
      ? t('loadManagement.limitMethods.none')
      : defaultsOnly && m === 'evse_defaults_l1'
        ? t('loadManagement.limitMethods.evse_defaults_l1_default')
        : t(`loadManagement.limitMethods.${m}`);
  const balancingLocked = isEvseDefaultsMethod(limitMethod) && !unitBoxBudgets;

  return (
    <div className="space-y-4">
      <FactRow label={t('loadManagement.type')}>
        {station.chargingKind === 'dc' ? t('sites.levelDcFast') : t('sites.levelL2')}
      </FactRow>
      <FactRow label={t('loadManagement.capacity')}>
        {capacityValue(t, {
          currentDrawKw: station.currentDrawKw,
          maxContinuousKw: station.allocatedLimitKw ?? station.maxPowerKw,
        })}
      </FactRow>
      <AllocationBar
        currentKw={station.currentDrawKw}
        limitKw={station.allocatedLimitKw ?? station.maxPowerKw}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {strategy === 'priority_based' && (
          <div className="grid gap-2">
            <HintedLabel
              label={t('loadManagement.priority')}
              hint={t('loadManagement.priorityHint')}
            />
            {priorityEditable ? (
              <Select
                aria-label={t('loadManagement.priorityFor', { stationId: station.stationId })}
                value={priority}
                onChange={(e) => {
                  priorityMutation.mutate(Number(e.target.value));
                }}
                className="w-full"
              >
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="text-sm">{priority}</span>
            )}
          </div>
        )}
        <div className="grid gap-2">
          <HintedLabel
            label={t('loadManagement.minPower')}
            hint={t('loadManagement.minPowerHint')}
          />
          {canWrite ? (
            <MinPowerInput
              station={station}
              onSave={(kw) => {
                minPowerMutation.mutate(kw);
              }}
            />
          ) : (
            <span className="text-sm">{station.loadMinPowerKw ?? t('common.na')}</span>
          )}
        </div>
        <div className="grid gap-2">
          <HintedLabel
            label={t('loadManagement.limitUnit')}
            hint={t('loadManagement.limitUnitHint')}
          />
          <span className="text-sm" data-testid="circuit-station-rate-unit">
            {station.rateUnit ?? 'W'}
          </span>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="grid gap-2" data-testid="circuit-station-balancing">
          <HintedLabel
            label={t('loadManagement.balancingMode')}
            hint={t('loadManagement.balancingModeHint')}
          />
          {balancingLocked ? (
            <span
              className="text-sm"
              data-testid="circuit-station-balancing-locked"
              title={t('loadManagement.balancingModeLockedNote')}
            >
              {t('loadManagement.balancingModeSetByMethod')}
            </span>
          ) : canWrite ? (
            <Select
              aria-label={t('loadManagement.balancingModeFor', { stationId: station.stationId })}
              value={balancingMode}
              disabled={balancingMutation.isPending}
              onChange={(e) => {
                if (isBalancingMode(e.target.value)) balancingMutation.mutate(e.target.value);
              }}
              className="w-full"
            >
              <option value="station">{t('loadManagement.balancingModeStation')}</option>
              <option value="evse">{t('loadManagement.balancingModeEvse')}</option>
            </Select>
          ) : (
            <span className="text-sm">
              {balancingMode === 'evse'
                ? t('loadManagement.balancingModeEvse')
                : t('loadManagement.balancingModeStation')}
            </span>
          )}
          {station.evseLimitsRefusedAt != null && (
            <Badge
              variant="warning"
              title={t('loadManagement.evseLimitsRefusedNote')}
              data-testid="circuit-station-evse-refused"
            >
              {t('loadManagement.evseLimitsRefused')}
            </Badge>
          )}
        </div>
        <div className="grid gap-2" data-testid="circuit-station-limit-method">
          <div className="flex items-center gap-2">
            <HintedLabel
              label={t('loadManagement.limitMethod')}
              hint={t('loadManagement.limitMethodHint')}
            />
            {station.limitCheckStatus != null && (
              <Badge
                variant={METHOD_STATUS_VARIANT[station.limitCheckStatus]}
                data-testid="circuit-station-limit-check"
              >
                {t(`limitCheck.methodStatuses.${station.limitCheckStatus}` as const)}
              </Badge>
            )}
          </div>
          {canWrite ? (
            <Select
              aria-label={t('loadManagement.limitMethodFor', { stationId: station.stationId })}
              value={limitMethod ?? ''}
              disabled={limitMethodMutation.isPending}
              onChange={(e) => {
                const value = e.target.value;
                if (isLoadLimitMethod(value)) setPendingMethod(value);
              }}
              className="w-full"
            >
              {limitMethod == null && (
                <option value="" disabled={defaultsOnly}>
                  {methodLabel(null)}
                </option>
              )}
              {methodOptions.map((m) => (
                <option key={m} value={m} disabled={defaultsOnly && !isEvseDefaultsMethod(m)}>
                  {methodLabel(m)}
                </option>
              ))}
            </Select>
          ) : (
            <span className="text-sm">{methodLabel(limitMethod)}</span>
          )}
        </div>
        <div className="grid content-end gap-2">
          <StartButton
            label={canWrite ? t('loadManagement.runCheck') : t('loadManagement.viewCheck')}
            onClick={() => {
              setCheckOpen(true);
            }}
            testId="circuit-station-run-limit-check"
            ariaLabel={t('loadManagement.limitCheckFor', { stationId: station.stationId })}
          />
          {station.limitRefusalBackoff === true && (
            <Badge variant="warning" data-testid="circuit-station-refusal-backoff">
              {t('loadManagement.runLimitCheck')}
            </Badge>
          )}
        </div>
      </div>
      {writeError != null && (
        <p className="text-sm text-destructive">
          {getErrorMessage(writeError, t, 'loadManagement.saveFailed')}
        </p>
      )}
      {station.usesUnits !== true && (
        <Table>
          <TableBody>
            <StationEvseLimitsRow
              stationId={station.id}
              evseLimits={station.evseLimits ?? []}
              colSpan={1}
            />
          </TableBody>
        </Table>
      )}
      {checkOpen && (
        <Suspense fallback={null}>
          <LimitCheckDialog
            open={checkOpen}
            onOpenChange={setCheckOpen}
            stationId={station.id}
            stationOcppId={station.stationId}
            isOnline={station.isOnline}
          />
        </Suspense>
      )}
      <ConfirmDialog
        open={pendingMethod != null}
        onOpenChange={(open) => {
          if (!open) setPendingMethod(null);
        }}
        title={t('loadManagement.limitMethodConfirmTitle')}
        description={t('loadManagement.limitMethodConfirmDescription', {
          stationId: station.stationId,
          method: methodLabel(pendingMethod),
        })}
        confirmLabel={t('loadManagement.limitMethodConfirm')}
        onConfirm={() => {
          if (pendingMethod != null) limitMethodMutation.mutate(pendingMethod);
          setPendingMethod(null);
        }}
      />
    </div>
  );
}

/**
 * The right pane of the Electrical Infrastructure area: the detail of the
 * item the left tree selected. The facts sit in the body; the action buttons
 * of a component sit on the right of the card header.
 */
export function InfrastructureDetail({
  siteId,
  selection,
  hierarchy,
  stations,
  transformers,
  canWrite,
  strategy,
  onRefresh,
}: {
  siteId: string;
  selection: InfrastructureSelection | null;
  hierarchy: DetailNode[];
  stations: CircuitStationStatus[];
  transformers: TransformerItem[];
  canWrite: boolean;
  strategy: LoadAllocationStrategy | undefined;
  onRefresh: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [transformerEditOpen, setTransformerEditOpen] = useState(false);
  const [transformerDeleteOpen, setTransformerDeleteOpen] = useState(false);
  const transformerDelete = useMutation({
    mutationFn: () => api.delete(`/v1/sites/${siteId}/transformers/${transformerId ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId] });
      setTransformerDeleteOpen(false);
      onRefresh();
    },
  });
  const [panelEditOpen, setPanelEditOpen] = useState(false);
  const [addCircuitOpen, setAddCircuitOpen] = useState(false);
  const [addSubPanelOpen, setAddSubPanelOpen] = useState(false);
  const [addPanelLoadOpen, setAddPanelLoadOpen] = useState(false);
  const unmanagedDelete = useMutation({
    mutationFn: (loadId: string) => api.delete(`/v1/sites/${siteId}/unmanaged-loads/${loadId}`),
    onSuccess: () => {
      onRefresh();
      setUnmanagedDeleteLoad(null);
    },
  });
  const [unmanagedEditLoad, setUnmanagedEditLoad] = useState<DetailUnmanaged | null>(null);
  const [unmanagedDeleteLoad, setUnmanagedDeleteLoad] = useState<DetailUnmanaged | null>(null);
  const [panelDeleteOpen, setPanelDeleteOpen] = useState(false);
  const panelDelete = useMutation({
    mutationFn: () => api.delete(`/v1/sites/${siteId}/panels/${panelId ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
      onRefresh();
    },
  });
  const [circuitEditOpen, setCircuitEditOpen] = useState(false);
  const [circuitDeleteOpen, setCircuitDeleteOpen] = useState(false);
  const [addCircuitLoadOpen, setAddCircuitLoadOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const circuitDelete = useMutation({
    mutationFn: () =>
      api.delete(`/v1/sites/${siteId}/panels/${panelId ?? ''}/circuits/${circuitId ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
      onRefresh();
    },
  });
  const [removeOpen, setRemoveOpen] = useState(false);
  const removeStation = useMutation({
    mutationFn: () =>
      api.patch(`/v1/sites/${siteId}/stations/${stationId ?? ''}/circuit`, {
        circuitId: null,
      }),
    onSuccess: () => {
      setRemoveOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
      onRefresh();
    },
  });

  let transformerId: string | null = null;
  let panelId: string | null = null;
  let circuitId: string | null = null;
  let stationId: string | null = null;

  const notFound = (
    <Card>
      <CardContent className="pt-6">
        <EmptyState>{t('loadManagement.selectItem')}</EmptyState>
      </CardContent>
    </Card>
  );
  const allCircuitStationIds = hierarchy.flatMap((node) => {
    const ids: string[] = [];
    const walk = (n: DetailNode): void => {
      for (const c of n.circuits) {
        for (const st of c.stations) ids.push(st.id);
      }
      n.childPanels.forEach(walk);
    };
    walk(node);
    return ids;
  });

  if (selection == null) {
    return (
      <Card>
        <CardContent className="pt-6">
          <EmptyState>{t('loadManagement.selectItem')}</EmptyState>
        </CardContent>
      </Card>
    );
  }

  let title: string;
  let badge: string | null = null;
  let body: React.JSX.Element;
  let actions: React.JSX.Element | null = null;

  if (selection.kind === 'station') {
    const station = stations.find((s) => s.id === selection.id);
    if (station == null) return notFound;
    title = station.stationId;
    badge = station.isOnline ? t('status.online') : t('status.offline');
    stationId = station.id;
    body = (
      <StationBody
        siteId={siteId}
        station={station}
        strategy={strategy}
        canWrite={canWrite}
        initialCheckOpen={
          new URLSearchParams(window.location.search).get('check') === '1' &&
          new URLSearchParams(window.location.search).get('station') === station.id
        }
      />
    );
    if (canWrite) {
      actions = (
        <Button
          variant="destructive"
          onClick={() => {
            removeStation.reset();
            setRemoveOpen(true);
          }}
        >
          {t('loadManagement.removeStation')}
        </Button>
      );
    }
  } else if (selection.kind === 'transformer') {
    const transformer = transformers.find((tx) => tx.id === selection.id);
    if (transformer == null) return notFound;
    const node = findNode(hierarchy, selection.id);
    title = transformer.name;
    transformerId = transformer.id;
    body = <TransformerFacts transformer={transformer} node={node} />;
    if (canWrite) {
      actions = (
        <>
          <Button
            variant="outline"
            onClick={() => {
              setTransformerEditOpen(true);
            }}
          >
            {t('common.edit')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              transformerDelete.reset();
              setTransformerDeleteOpen(true);
            }}
          >
            {t('common.delete')}
          </Button>
        </>
      );
    }
  } else if (selection.kind === 'panel') {
    const node = findNode(hierarchy, selection.id);
    if (node == null) return notFound;
    title = node.name;
    panelId = node.id;
    body = <PanelFacts node={node} />;
    if (canWrite) {
      actions = (
        <>
          <Button
            variant="outline"
            onClick={() => {
              setPanelEditOpen(true);
            }}
          >
            {t('common.edit')}
          </Button>
          <CreateButton
            label={t('loadManagement.addCircuit')}
            variant="outline"
            onClick={() => {
              setAddCircuitOpen(true);
            }}
          />
          <CreateButton
            label={t('loadManagement.addSubPanel')}
            variant="outline"
            onClick={() => {
              setAddSubPanelOpen(true);
            }}
          />
          <CreateButton
            label={t('loadManagement.addUnmanagedLoad')}
            variant="outline"
            onClick={() => {
              setAddPanelLoadOpen(true);
            }}
          />
          <Button
            variant="destructive"
            onClick={() => {
              setPanelDeleteOpen(true);
            }}
          >
            {t('common.delete')}
          </Button>
        </>
      );
    }
  } else if (selection.kind === 'circuit') {
    const circuit = findCircuit(hierarchy, selection.id);
    if (circuit == null) return notFound;
    const panel =
      hierarchy.map((node) => findCircuitPanel(node, selection.id)).find((n) => n != null) ?? null;
    title = circuit.name;
    panelId = panel?.id ?? null;
    circuitId = circuit.id;
    body = <CircuitFacts circuit={circuit} />;
    if (canWrite) {
      actions = (
        <>
          <Button
            variant="outline"
            onClick={() => {
              setCircuitEditOpen(true);
            }}
          >
            {t('common.edit')}
          </Button>
          <CreateButton
            label={t('loadManagement.addStation')}
            variant="outline"
            onClick={() => {
              setAssignOpen(true);
            }}
          />
          <CreateButton
            label={t('loadManagement.addUnmanagedLoad')}
            variant="outline"
            onClick={() => {
              setAddCircuitLoadOpen(true);
            }}
          />
          <Button
            variant="destructive"
            onClick={() => {
              setCircuitDeleteOpen(true);
            }}
          >
            {t('common.delete')}
          </Button>
        </>
      );
    }
  } else if (selection.kind === 'unit') {
    const station = stations.find((s) => s.id === selection.stationId);
    if (station == null) return notFound;
    return <UnitCard siteId={siteId} station={station} unitId={selection.id} canWrite={canWrite} />;
  } else {
    const load = findUnmanaged(hierarchy, selection.id);
    if (load == null) return notFound;
    title = load.name;
    body = (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>
          {t('loadManagement.kindUnmanagedLoad')}
        </FactPair>
        <FactPair label={t('loadManagement.estimatedDraw')}>
          {formatNumber(load.estimatedDrawKw, 1)}
        </FactPair>
      </div>
    );
    if (canWrite) {
      actions = (
        <>
          <Button
            variant="outline"
            onClick={() => {
              setUnmanagedEditLoad(load);
            }}
          >
            {t('common.edit')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              setUnmanagedDeleteLoad(load);
            }}
          >
            {t('common.delete')}
          </Button>
        </>
      );
    }
  }

  const panelNode = panelId != null ? findNode(hierarchy, panelId) : null;
  const circuit = circuitId != null ? findCircuit(hierarchy, circuitId) : null;
  const selectedStation = stationId != null ? stations.find((s) => s.id === stationId) : null;
  const transformer =
    transformerId != null ? transformers.find((tx) => tx.id === transformerId) : null;

  return (
    <Card data-testid="infrastructure-detail">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <CardTitle className="min-w-0 truncate">{title}</CardTitle>
          {badge != null && (
            <Badge variant={badge === t('status.online') ? 'success' : 'outline'}>{badge}</Badge>
          )}
        </div>
        {actions != null && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </CardHeader>
      <CardContent className="space-y-3">{body}</CardContent>

      <TransformerForm
        siteId={siteId}
        {...(transformer != null ? { transformer } : {})}
        panels={hierarchy}
        open={transformerEditOpen && transformer != null}
        onClose={() => {
          setTransformerEditOpen(false);
        }}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: ['sites', siteId] });
          onRefresh();
        }}
      />
      <ConfirmDialog
        open={transformerDeleteOpen}
        onOpenChange={setTransformerDeleteOpen}
        title={t('loadManagement.deleteTransformer')}
        description={t('loadManagement.confirmDeleteTransformer')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          transformerDelete.mutate();
          return false;
        }}
        isPending={transformerDelete.isPending}
      >
        {transformerDelete.isError && (
          <p className="text-sm text-destructive">
            {getErrorMessage(transformerDelete.error, t, 'loadManagement.saveFailed')}
          </p>
        )}
      </ConfirmDialog>

      <PanelForm
        siteId={siteId}
        {...(panelNode != null ? { panel: panelNode } : {})}
        panels={hierarchy}
        transformers={transformers}
        open={panelEditOpen && panelNode != null}
        onClose={() => {
          setPanelEditOpen(false);
        }}
        onSaved={onRefresh}
      />
      <PanelForm
        siteId={siteId}
        panels={hierarchy}
        transformers={transformers}
        {...(panelId != null ? { defaultParentPanelId: panelId } : {})}
        open={addSubPanelOpen}
        onClose={() => {
          setAddSubPanelOpen(false);
        }}
        onSaved={onRefresh}
      />
      <CircuitForm
        siteId={siteId}
        panelId={panelId ?? ''}
        panelVoltageV={panelNode?.voltageV ?? 230}
        panelPhases={panelNode?.phases ?? 3}
        open={addCircuitOpen}
        onClose={() => {
          setAddCircuitOpen(false);
        }}
        onSaved={onRefresh}
      />
      <CircuitForm
        siteId={siteId}
        panelId={panelId ?? ''}
        panelVoltageV={panelNode?.voltageV ?? 230}
        panelPhases={panelNode?.phases ?? 3}
        {...(circuit != null ? { circuit } : {})}
        open={circuitEditOpen}
        onClose={() => {
          setCircuitEditOpen(false);
        }}
        onSaved={onRefresh}
      />
      <UnmanagedLoadForm
        siteId={siteId}
        {...(panelId != null ? { panelId } : {})}
        open={addPanelLoadOpen}
        onClose={() => {
          setAddPanelLoadOpen(false);
        }}
        onSaved={onRefresh}
      />
      <UnmanagedLoadForm
        siteId={siteId}
        {...(unmanagedEditLoad != null
          ? {
              load: {
                id: String(unmanagedEditLoad.id),
                name: unmanagedEditLoad.name,
                estimatedDrawKw: unmanagedEditLoad.estimatedDrawKw,
              },
            }
          : {})}
        open={unmanagedEditLoad != null}
        onClose={() => {
          setUnmanagedEditLoad(null);
        }}
        onSaved={onRefresh}
      />
      <ConfirmDialog
        open={unmanagedDeleteLoad != null}
        onOpenChange={(open) => {
          if (!open) {
            unmanagedDelete.reset();
            setUnmanagedDeleteLoad(null);
          }
        }}
        title={t('loadManagement.deleteUnmanagedLoadTitle')}
        description={t('loadManagement.deleteUnmanagedLoadDescription', {
          name: unmanagedDeleteLoad?.name ?? '',
        })}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          if (unmanagedDeleteLoad != null) unmanagedDelete.mutate(String(unmanagedDeleteLoad.id));
          return false;
        }}
        isPending={unmanagedDelete.isPending}
      >
        {unmanagedDelete.isError && (
          <p className="text-sm text-destructive">
            {getErrorMessage(unmanagedDelete.error, t, 'loadManagement.saveFailed')}
          </p>
        )}
      </ConfirmDialog>
      <UnmanagedLoadForm
        siteId={siteId}
        {...(circuitId != null ? { circuitId } : {})}
        open={addCircuitLoadOpen}
        onClose={() => {
          setAddCircuitLoadOpen(false);
        }}
        onSaved={onRefresh}
      />
      <AssignStationDialog
        siteId={siteId}
        circuitId={circuitId ?? ''}
        stations={stations.map((s) => ({
          id: s.id,
          stationId: s.stationId,
          currentDrawKw: s.currentDrawKw,
          allocatedLimitKw: s.allocatedLimitKw,
          maxPowerKw: s.maxPowerKw,
          loadPriority: s.loadPriority ?? 5,
          isOnline: s.isOnline,
          hasActiveSession: s.hasActiveSession,
        }))}
        assignedStationIds={allCircuitStationIds}
        open={assignOpen}
        onClose={() => {
          setAssignOpen(false);
        }}
        onAssigned={onRefresh}
      />
      <ConfirmDialog
        open={panelDeleteOpen}
        onOpenChange={setPanelDeleteOpen}
        title={t('loadManagement.deletePanel')}
        description={t('loadManagement.confirmDeletePanel')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          panelDelete.mutate();
        }}
        isPending={panelDelete.isPending}
      />
      <ConfirmDialog
        open={circuitDeleteOpen}
        onOpenChange={setCircuitDeleteOpen}
        title={t('loadManagement.deleteCircuit')}
        description={t('loadManagement.confirmDeleteCircuit')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          circuitDelete.mutate();
        }}
        isPending={circuitDelete.isPending}
      />
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={(open) => {
          if (!open) {
            setRemoveOpen(false);
            removeStation.reset();
          }
        }}
        title={t('loadManagement.removeStationTitle')}
        description={t('loadManagement.removeStationDescription', {
          station: selectedStation?.stationId ?? '',
        })}
        confirmLabel={t('loadManagement.removeStation')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          removeStation.mutate();
          return false;
        }}
        isPending={removeStation.isPending}
      >
        {removeStation.isError && (
          <p className="text-sm text-destructive">
            {getErrorMessage(removeStation.error, t, 'loadManagement.saveFailed')}
          </p>
        )}
      </ConfirmDialog>
    </Card>
  );
}
