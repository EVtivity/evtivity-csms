// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { TreeNodeIcon } from './TreeNodeIcon';
import { SearchInput } from '@/components/search-input';
import { CircuitStationTable, type CircuitStationStatus } from './CircuitStationTable';
import type { InfrastructureSelection } from './load-management-types';
import { isTransformerNode, type TransformerItem } from './load-management-types';
import { EmptyState } from '@/components/ui/content-state';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { matchesSearch as matches } from './tree-search';
import { stationUnitsQuery } from './use-station-units';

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
  phaseConnections?: string | null;
  voltageV?: number | null;
  phaseRotation?: string | null;
  unmanagedLoads: UnmanagedLoad[];
  stations: CircuitStationStatus[];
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
  currentDrawKw: number;
  availableKw: number;
  utilization: number;
  totalConnectedKw: number;
  phaseConnections?: string | null;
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
  limitReserved?: boolean;
  isOnline: boolean;
  hasActiveSession: boolean;
  usesUnits?: boolean;
}

interface PanelTreeProps {
  siteId: string;
  hierarchy: PanelStatus[];
  stations: StationStatus[];
  /** The site's transformers (`GET /v1/sites/:siteId/transformers`). */
  transformers?: TransformerItem[];
  /** The item the right pane shows; its row is highlighted. */
  selection?: InfrastructureSelection | null;
  onSelect: (selection: InfrastructureSelection) => void;
  /** The person may add a panel, so an empty tree says so. */
  canWrite?: boolean;
  /** A station to show: the nodes above it start open and its row scrolls into view. */
  focusStationId?: string | null;
}

/** Ids of the transformer nodes in the tree (rated and linked). */
function treeTransformerIds(nodes: PanelStatus[], ids = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (isTransformerNode(node)) ids.add(node.id);
    treeTransformerIds(node.childPanels, ids);
  }
  return ids;
}

function getAssignedStationIds(panels: PanelStatus[]): Set<string> {
  const ids = new Set<string>();
  for (const panel of panels) {
    for (const circuit of panel.circuits) {
      for (const station of circuit.stations) ids.add(station.id);
    }
    const childIds = getAssignedStationIds(panel.childPanels);
    for (const id of childIds) ids.add(id);
  }
  return ids;
}

/**
 * The left pane of the Electrical Infrastructure area: the tree of the
 * high-level components down to the stations, with branch glyphs, expanded by
 * default. A row selects; the details and the actions live in the right pane.
 */
export function PanelTree({
  siteId,
  hierarchy,
  stations,
  transformers = [],
  selection = null,
  onSelect,
  canWrite = false,
  focusStationId = null,
}: PanelTreeProps): React.JSX.Element {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'onCircuit' | 'notOnCircuit'>('onCircuit');
  useEffect(() => {
    if (focusStationId == null) return;
    document.getElementById(`lm-station-${focusStationId}`)?.scrollIntoView({ block: 'center' });
  }, [focusStationId]);

  const filtering = filter.trim() !== '';
  const assignedIds = getAssignedStationIds(hierarchy);
  const allNotOnCircuit = stations.filter((s) => !assignedIds.has(s.id));
  const stationsNotOnCircuit = allNotOnCircuit.filter((s) => matches(filter, s.stationId));
  // The search also finds a station by the name of one of its units.
  const unitStations = stations.filter((s) => s.usesUnits === true && assignedIds.has(s.id));
  const unitQueries = useQueries({
    queries: unitStations.map((s) => ({ ...stationUnitsQuery(siteId, s.id), enabled: filtering })),
  });
  const search: TreeSearch = {
    filter,
    unitNames: new Map(
      unitStations.map((s, i): [string, string[] | null] => {
        const query = unitQueries[i];
        const loading = query?.isPending !== false;
        return [s.id, loading ? null : (query.data?.units ?? []).map((u) => u.name)];
      }),
    ),
  };
  const inTree = treeTransformerIds(hierarchy);
  const unlinkedTransformers = transformers
    .filter((tx) => !inTree.has(tx.id))
    .filter((tx) => matches(filter, tx.name));
  const ctx: TreeContext = {
    siteId,
    selection,
    onSelect,
    focusStationId,
    transformers,
    stations,
    search,
  };
  const nothingFound =
    filtering &&
    unlinkedTransformers.length === 0 &&
    !hierarchy.some((node) => nodeMatches(search, node));

  return (
    <div className="min-w-0 space-y-4">
      <SearchInput
        value={filter}
        onDebouncedChange={setFilter}
        placeholder={t('loadManagement.searchComponents')}
        ariaLabel={t('loadManagement.searchComponents')}
        className="max-w-none"
      />
      <SegmentedControl
        aria-label={t('loadManagement.stationViews')}
        value={view}
        onValueChange={setView}
        options={[
          { value: 'onCircuit', label: t('loadManagement.managedStations') },
          { value: 'notOnCircuit', label: t('loadManagement.unmanagedStations') },
        ]}
      />
      {view === 'notOnCircuit' && (
        <div className="min-w-0" data-testid="stations-not-on-circuit">
          {stationsNotOnCircuit.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {t(
                stations.length === 0
                  ? 'sites.noStationsAtSite'
                  : allNotOnCircuit.length === 0
                    ? 'loadManagement.stationsNotOnCircuitEmpty'
                    : 'common.noSearchMatches',
              )}
            </p>
          ) : (
            <div className="space-y-1">
              {stationsNotOnCircuit.map((station) => (
                <button
                  key={station.id}
                  type="button"
                  onClick={() => {
                    onSelect({ kind: 'station', id: station.id });
                  }}
                  aria-current={
                    selection?.kind === 'station' && selection.id === station.id
                      ? 'true'
                      : undefined
                  }
                  className={`flex w-full items-center gap-2 rounded-sm border px-2 py-1.5 text-left text-sm transition-colors ${
                    selection?.kind === 'station' && selection.id === station.id
                      ? 'border-primary bg-accent'
                      : 'border-transparent hover:bg-muted'
                  }`}
                >
                  <TreeNodeIcon kind="station" />
                  <span className="min-w-0 truncate">{station.stationId}</span>
                  <StationOnlineBadge isOnline={station.isOnline} className="shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {view === 'onCircuit' && hierarchy.length > 0 && (
        <div className="min-w-0" data-testid="panel-tree-scroll">
          {hierarchy.map((node) => (
            <TreeNodeView key={node.id} ctx={ctx} node={node} />
          ))}
        </div>
      )}

      {view === 'onCircuit' && hierarchy.length === 0 && (
        <EmptyState>
          {canWrite ? t('loadManagement.noPanels') : t('loadManagement.noPanelsView')}
        </EmptyState>
      )}

      {view === 'onCircuit' && hierarchy.length > 0 && nothingFound && (
        <EmptyState>{t('common.noSearchMatches')}</EmptyState>
      )}

      {view === 'onCircuit' && unlinkedTransformers.length > 0 && (
        <div
          className="min-w-0 rounded-lg border border-dashed p-3"
          data-testid="unlinked-transformers"
        >
          <p className="text-sm font-medium">{t('loadManagement.unlinkedTransformers')}</p>
          <div className="mt-2 space-y-1">
            {unlinkedTransformers.map((tx) => (
              <button
                key={tx.id}
                type="button"
                data-testid={`unlinked-transformer-${tx.id}`}
                onClick={() => {
                  onSelect({ kind: 'transformer', id: tx.id });
                }}
                aria-current={
                  selection?.kind === 'transformer' && selection.id === tx.id ? 'true' : undefined
                }
                className={`flex w-full items-center gap-2 rounded-sm border px-2 py-1.5 text-left text-sm transition-colors ${
                  selection?.kind === 'transformer' && selection.id === tx.id
                    ? 'border-primary bg-accent'
                    : 'border-transparent hover:bg-muted'
                }`}
              >
                <TreeNodeIcon kind="transformer" />
                <span className="min-w-0 truncate font-medium">{tx.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface TreeContext {
  siteId: string;
  selection: InfrastructureSelection | null;
  onSelect: (selection: InfrastructureSelection) => void;
  focusStationId: string | null;
  transformers: TransformerItem[];
  stations: StationStatus[];
  search: TreeSearch;
}

/** The search text and the unit names of each station with units, null while they load. */
interface TreeSearch {
  filter: string;
  unitNames: ReadonlyMap<string, readonly string[] | null>;
}

/** What a found node passes on: everything below it stays, so nothing filters there. */
function below(ctx: TreeContext, name: string): TreeContext {
  return matches(ctx.search.filter, name) ? { ...ctx, search: { ...ctx.search, filter: '' } } : ctx;
}

function loadMatches(search: TreeSearch, load: UnmanagedLoad): boolean {
  return matches(search.filter, load.name);
}

/** A node or circuit shows during a search when its own name or a child matches. */
function circuitMatches(search: TreeSearch, circuit: CircuitStatus): boolean {
  if (matches(search.filter, circuit.name)) return true;
  if (circuit.unmanagedLoads.some((load) => loadMatches(search, load))) return true;
  return circuit.stations.some((station) => {
    if (matches(search.filter, station.stationId)) return true;
    const units = search.unitNames.get(station.id);
    // While the units load, one of them may still match.
    return units === null || units?.some((name) => matches(search.filter, name)) === true;
  });
}

function nodeMatches(search: TreeSearch, node: PanelStatus): boolean {
  if (matches(search.filter, node.name)) return true;
  if (node.circuits.some((circuit) => circuitMatches(search, circuit))) return true;
  if (node.unmanagedLoads.some((load) => loadMatches(search, load))) return true;
  return node.childPanels.some((child) => nodeMatches(search, child));
}

function TreeNodeView({ ctx, node }: { ctx: TreeContext; node: PanelStatus }): React.JSX.Element {
  if (isTransformerNode(node)) return <TransformerNode ctx={ctx} node={node} />;
  return <PanelNode ctx={ctx} panel={node} />;
}

/** One tree row: the branch glyphs, the chevron and the selectable name. */
function ThreadRow({
  ctx,
  node,
  selected,
  hasChildren,
  expanded,
  onToggle,
  render,
}: {
  ctx: TreeContext;
  node: PanelStatus;
  selected: boolean;
  hasChildren: boolean;
  expanded: boolean;
  onToggle: () => void;
  render: () => React.JSX.Element;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div
      className={`flex w-full min-w-0 items-center gap-1 rounded-sm px-2 py-1 text-left text-sm transition-colors ${
        selected ? 'bg-accent' : 'hover:bg-muted'
      }`}
    >
      {hasChildren ? (
        <button
          type="button"
          aria-label={expanded ? t('loadManagement.collapse') : t('loadManagement.expand')}
          aria-expanded={expanded}
          onClick={onToggle}
          className="rounded-sm p-1 transition-colors hover:bg-muted"
        >
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>
      ) : (
        <span className="w-6 shrink-0" aria-hidden="true" />
      )}
      <button
        type="button"
        onClick={() => {
          ctx.onSelect({ kind: isTransformerNode(node) ? 'transformer' : 'panel', id: node.id });
        }}
        aria-current={selected ? 'true' : undefined}
        className="min-w-0 flex-1 text-left"
      >
        {render()}
      </button>
    </div>
  );
}

function TransformerNode({
  ctx,
  node,
}: {
  ctx: TreeContext;
  node: PanelStatus;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(true);
  const selected = ctx.selection?.kind === 'transformer' && ctx.selection.id === node.id;
  const filtering = ctx.search.filter.trim() !== '';
  if (filtering && !nodeMatches(ctx.search, node)) return <></>;
  const childCtx = below(ctx, node.name);

  return (
    <div data-testid={`transformer-node-${node.id}`}>
      <ThreadRow
        ctx={ctx}
        node={node}
        selected={selected}
        hasChildren={node.childPanels.length > 0}
        expanded={expanded || filtering}
        onToggle={() => {
          setExpanded(!expanded);
        }}
        render={() => (
          <span className="flex min-w-0 items-center gap-2 text-sm">
            <TreeNodeIcon kind="transformer" />
            <span className="min-w-0 truncate font-medium">{node.name}</span>
          </span>
        )}
      />
      {(expanded || filtering) && node.childPanels.length > 0 && (
        <div className="ml-4">
          {node.childPanels.map((child) => (
            <TreeNodeView key={child.id} ctx={childCtx} node={child} />
          ))}
        </div>
      )}
    </div>
  );
}

function PanelNode({ ctx, panel }: { ctx: TreeContext; panel: PanelStatus }): React.JSX.Element {
  const [expanded, setExpanded] = useState(true);
  const selected = ctx.selection?.kind === 'panel' && ctx.selection.id === panel.id;
  const hasChildren =
    panel.circuits.length > 0 || panel.childPanels.length > 0 || panel.unmanagedLoads.length > 0;
  const filtering = ctx.search.filter.trim() !== '';
  if (filtering && !nodeMatches(ctx.search, panel)) return <></>;
  const childCtx = below(ctx, panel.name);

  return (
    <div>
      <ThreadRow
        ctx={ctx}
        node={panel}
        selected={selected}
        hasChildren={hasChildren}
        expanded={expanded || filtering}
        onToggle={() => {
          setExpanded(!expanded);
        }}
        render={() => (
          <span className="flex min-w-0 items-center gap-2 text-sm">
            <TreeNodeIcon kind="panel" />
            <span className="min-w-0 truncate">{panel.name}</span>
          </span>
        )}
      />
      {(expanded || filtering) && hasChildren && (
        <div className="ml-4">
          {panel.circuits.map((circuit) => (
            <CircuitNode key={circuit.id} ctx={childCtx} circuit={circuit} />
          ))}
          {panel.unmanagedLoads.map((load) => (
            <UnmanagedLoadItem key={load.id} ctx={childCtx} load={load} />
          ))}
          {panel.childPanels.map((child) => (
            <TreeNodeView key={child.id} ctx={childCtx} node={child} />
          ))}
        </div>
      )}
    </div>
  );
}

function CircuitNode({
  ctx,
  circuit,
}: {
  ctx: TreeContext;
  circuit: CircuitStatus;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const selected = ctx.selection?.kind === 'circuit' && ctx.selection.id === circuit.id;
  const hasChildren = circuit.stations.length > 0 || circuit.unmanagedLoads.length > 0;
  const filtering = ctx.search.filter.trim() !== '';
  const mergedStations = circuit.stations.map((station) => ({
    ...station,
    ...ctx.stations.find((s) => s.id === station.id),
  }));
  if (filtering && !circuitMatches(ctx.search, circuit)) return <></>;
  const childCtx = below(ctx, circuit.name);

  return (
    <div>
      <div
        className={`flex w-full min-w-0 items-center gap-1 rounded-sm px-2 py-1 text-left text-sm transition-colors ${
          selected ? 'bg-accent' : 'hover:bg-muted'
        }`}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={expanded ? t('loadManagement.collapse') : t('loadManagement.expand')}
            aria-expanded={expanded || filtering}
            onClick={() => {
              setExpanded(!expanded);
            }}
            className="rounded-sm p-1 transition-colors hover:bg-muted"
          >
            {expanded || filtering ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>
        ) : (
          <span className="w-6 shrink-0" aria-hidden="true" />
        )}
        <button
          type="button"
          onClick={() => {
            ctx.onSelect({ kind: 'circuit', id: circuit.id });
          }}
          aria-current={selected ? 'true' : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <TreeNodeIcon kind="circuit" />
          <span className="min-w-0 truncate">{circuit.name}</span>
        </button>
      </div>
      {(expanded || filtering) && hasChildren && (
        <div className="ml-4">
          {circuit.stations.length > 0 && (
            <CircuitStationTable
              siteId={ctx.siteId}
              stations={mergedStations}
              filter={childCtx.search.filter}
              selectedId={ctx.selection?.kind === 'station' ? ctx.selection.id : null}
              selectedUnitId={ctx.selection?.kind === 'unit' ? ctx.selection.id : null}
              onSelect={ctx.onSelect}
            />
          )}
          {circuit.unmanagedLoads.map((load) => (
            <UnmanagedLoadItem key={load.id} ctx={childCtx} load={load} />
          ))}
        </div>
      )}
    </div>
  );
}

function UnmanagedLoadItem({
  ctx,
  load,
}: {
  ctx: TreeContext;
  load: UnmanagedLoad;
}): React.JSX.Element {
  const selected = ctx.selection?.kind === 'unmanaged' && ctx.selection.id === String(load.id);
  if (!loadMatches(ctx.search, load)) return <></>;
  return (
    <div
      className={`flex w-full min-w-0 items-center gap-1 rounded-sm px-2 py-1 text-left text-sm transition-colors ${
        selected ? 'bg-accent' : 'hover:bg-muted'
      }`}
    >
      {/* The place of the chevron, so the icon lines up with the rows beside it. */}
      <span className="w-6 shrink-0" aria-hidden="true" />
      <button
        type="button"
        onClick={() => {
          ctx.onSelect({ kind: 'unmanaged', id: String(load.id) });
        }}
        aria-current={selected ? 'true' : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <TreeNodeIcon kind="unmanaged" />
        <span className="min-w-0 truncate">{load.name}</span>
      </button>
    </div>
  );
}
