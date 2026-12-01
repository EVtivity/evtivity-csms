// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { TreeNodeIcon } from './TreeNodeIcon';
import { Badge } from '@/components/ui/badge';
import { SearchInput } from '@/components/search-input';
import { Button } from '@/components/ui/button';
import { CircuitStationTable, type CircuitStationStatus } from './CircuitStationTable';
import type { InfrastructureSelection } from './load-management-types';
import { isTransformerNode, type TransformerItem } from './load-management-types';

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
  focusStationId = null,
}: PanelTreeProps): React.JSX.Element {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'onCircuit' | 'notOnCircuit'>('onCircuit');
  useEffect(() => {
    if (focusStationId == null) return;
    document.getElementById(`lm-station-${focusStationId}`)?.scrollIntoView({ block: 'center' });
  }, [focusStationId]);

  const assignedIds = getAssignedStationIds(hierarchy);
  const stationsNotOnCircuit = stations
    .filter((s) => !assignedIds.has(s.id))
    .filter((s) => matches(filter, s.stationId));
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
    filter,
  };

  return (
    <div className="min-w-0 space-y-4">
      <SearchInput
        value={filter}
        onDebouncedChange={setFilter}
        placeholder={t('loadManagement.searchComponents')}
        ariaLabel={t('loadManagement.searchComponents')}
        className="max-w-none"
      />
      <div className="flex gap-2" role="group" aria-label={t('loadManagement.stationViews')}>
        <Button
          type="button"
          variant={view === 'onCircuit' ? 'secondary' : 'ghost'}
          aria-pressed={view === 'onCircuit'}
          onClick={() => {
            setView('onCircuit');
          }}
        >
          {t('loadManagement.managedStations')}
        </Button>
        <Button
          type="button"
          variant={view === 'notOnCircuit' ? 'secondary' : 'ghost'}
          aria-pressed={view === 'notOnCircuit'}
          onClick={() => {
            setView('notOnCircuit');
          }}
        >
          {t('loadManagement.unmanagedStations')}
        </Button>
      </div>
      {view === 'notOnCircuit' && (
        <div className="min-w-0" data-testid="stations-not-on-circuit">
          {stationsNotOnCircuit.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {t('loadManagement.stationsNotOnCircuitEmpty')}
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
                  <Badge
                    variant={station.isOnline ? 'success' : 'outline'}
                    className="shrink-0 text-xs"
                  >
                    {station.isOnline ? t('status.online') : t('status.offline')}
                  </Badge>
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
        <p className="py-4 text-center text-sm text-muted-foreground">
          {t('loadManagement.noPanels')}
        </p>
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
  filter: string;
}

/** A text matches the search filter; an empty filter matches everything. */
function matches(filter: string, text: string): boolean {
  return filter.trim() === '' || text.toLowerCase().includes(filter.trim().toLowerCase());
}

function loadMatches(filter: string, load: UnmanagedLoad): boolean {
  return matches(filter, load.name);
}

/** A node or circuit shows during a search when its own name or a child matches. */
function circuitMatches(
  filter: string,
  circuit: CircuitStatus,
  stations: StationStatus[],
): boolean {
  if (matches(filter, circuit.name)) return true;
  if (circuit.unmanagedLoads.some((load) => loadMatches(filter, load))) return true;
  // A station with units may hold a matching unit name; the unit rows filter
  // themselves inside CircuitStationTable.
  return circuit.stations.some(
    (station) =>
      matches(filter, station.stationId) ||
      stations.find((s) => s.id === station.id)?.usesUnits === true,
  );
}

function nodeMatches(filter: string, node: PanelStatus, stations: StationStatus[]): boolean {
  if (matches(filter, node.name)) return true;
  if (node.circuits.some((circuit) => circuitMatches(filter, circuit, stations))) return true;
  if (node.unmanagedLoads.some((load) => loadMatches(filter, load))) return true;
  return node.childPanels.some((child) => nodeMatches(filter, child, stations));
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
        <span className="w-5" aria-hidden="true" />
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
  const filtering = ctx.filter.trim() !== '';
  if (filtering && !nodeMatches(ctx.filter, node, ctx.stations)) return <></>;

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
          <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <TreeNodeIcon kind="transformer" />
            <span className="min-w-0 truncate font-medium">{node.name}</span>
          </span>
        )}
      />
      {(expanded || filtering) && node.childPanels.length > 0 && (
        <div className="ml-4">
          {node.childPanels.map((child) => (
            <TreeNodeView key={child.id} ctx={ctx} node={child} />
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
  const filtering = ctx.filter.trim() !== '';
  if (filtering && !nodeMatches(ctx.filter, panel, ctx.stations)) return <></>;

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
          <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <TreeNodeIcon kind="panel" />
            <span className="min-w-0 truncate">{panel.name}</span>
          </span>
        )}
      />
      {(expanded || filtering) && hasChildren && (
        <div className="ml-4">
          {panel.circuits.map((circuit) => (
            <CircuitNode key={circuit.id} ctx={ctx} circuit={circuit} />
          ))}
          {panel.unmanagedLoads.map((load) => (
            <UnmanagedLoadItem key={load.id} ctx={ctx} load={load} />
          ))}
          {panel.childPanels.map((child) => (
            <TreeNodeView key={child.id} ctx={ctx} node={child} />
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
  const filtering = ctx.filter.trim() !== '';
  const mergedStations = circuit.stations.map((station) => ({
    ...station,
    ...ctx.stations.find((s) => s.id === station.id),
  }));
  if (filtering && !circuitMatches(ctx.filter, circuit, ctx.stations)) {
    return <></>;
  }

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
          <span className="w-5" aria-hidden="true" />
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
              filter={ctx.filter}
              selectedId={ctx.selection?.kind === 'station' ? ctx.selection.id : null}
              selectedUnitId={ctx.selection?.kind === 'unit' ? ctx.selection.id : null}
              onSelect={ctx.onSelect}
            />
          )}
          {circuit.unmanagedLoads.map((load) => (
            <UnmanagedLoadItem key={load.id} ctx={ctx} load={load} />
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
  if (!matches(ctx.filter, load.name)) return <></>;
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          ctx.onSelect({ kind: 'unmanaged', id: String(load.id) });
        }}
        aria-current={selected ? 'true' : undefined}
        className={`flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm transition-colors ${
          selected ? 'bg-accent' : 'hover:bg-muted'
        }`}
      >
        <TreeNodeIcon kind="unmanaged" />
        <span className="min-w-0 truncate">{load.name}</span>
      </button>
    </div>
  );
}
