// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { type LoadAllocationStrategy } from '@evtivity/load-rules/load-allocation';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { EmptyState } from '@/components/ui/content-state';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatNumber } from '@/lib/formatting';
import { PanelForm } from './PanelForm';
import { CircuitForm } from './CircuitForm';
import { UnmanagedLoadForm } from './UnmanagedLoadForm';
import { AssignStationDialog } from './AssignStationDialog';
import { TransformerForm } from './TransformerForm';
import { type CircuitStationStatus } from './CircuitStationTable';
import {
  flattenPanelNodes,
  type InfrastructureSelection,
  type TransformerItem,
} from './load-management-types';
import { CircuitFacts } from './CircuitFacts';
import { FactPair } from './FactPair';
import { PanelFacts } from './PanelFacts';
import { StationBody } from './StationBody';
import { TransformerFacts } from './TransformerFacts';
import { UnitCard } from './UnitCard';
import type { UnitWithoutRatings } from './UnitRatingNotice';
import { SiblingNavButtons } from './SiblingNavButtons';
import { infrastructureSiblings } from './infrastructure-siblings';
import {
  type DetailNode,
  type DetailUnmanaged,
  findCircuit,
  findCircuitPanel,
  findNode,
  findStationPath,
  findUnmanaged,
} from './infrastructure-detail-tree';
import { type PaneBadge, stationBadges } from './station-badges';
import { StationLimitStatusBadge, StationLimitStatusMessage } from './StationLimitStatusBadge';
import { SaveError } from '@/components/ui/field-error';

export type { InfrastructureSelection } from './load-management-types';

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
  unitsWithoutRatings = [],
  strategy,
  onRefresh,
  onSelect,
}: {
  siteId: string;
  selection: InfrastructureSelection | null;
  hierarchy: DetailNode[];
  stations: CircuitStationStatus[];
  transformers: TransformerItem[];
  canWrite: boolean;
  unitsWithoutRatings?: readonly UnitWithoutRatings[] | undefined;
  strategy: LoadAllocationStrategy | undefined;
  onRefresh: () => void;
  /** The tree's selection setter: the previous and next arrows move the selection through it. */
  onSelect: (selection: InfrastructureSelection) => void;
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
  const [pickedEditLoad, setUnmanagedEditLoad] = useState<DetailUnmanaged | null>(null);
  // As read last, so the form sends the current value of a field nobody edits in it.
  const unmanagedEditLoad =
    pickedEditLoad == null
      ? null
      : (findUnmanaged(hierarchy, String(pickedEditLoad.id)) ?? pickedEditLoad);
  const [unmanagedDeleteLoad, setUnmanagedDeleteLoad] = useState<DetailUnmanaged | null>(null);
  const [panelDeleteOpen, setPanelDeleteOpen] = useState(false);
  const panelDelete = useMutation({
    meta: { errorToast: true },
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
    meta: { errorToast: true },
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
  let badges: PaneBadge[] = [];
  let body: React.JSX.Element;
  let actions: React.JSX.Element | null = null;

  if (selection.kind === 'station') {
    const station = stations.find((s) => s.id === selection.id);
    if (station == null) return notFound;
    title = station.stationId;
    badges = stationBadges(t, station);
    stationId = station.id;
    // Null for a station on no circuit: also right after it was removed from one.
    const path = findStationPath(hierarchy, station.id);
    body = (
      <StationBody
        key={station.id}
        siteId={siteId}
        station={station}
        path={path}
        strategy={strategy}
        canWrite={canWrite}
        initialCheckOpen={
          new URLSearchParams(window.location.search).get('check') === '1' &&
          new URLSearchParams(window.location.search).get('station') === station.id
        }
      />
    );
    if (canWrite && path != null) {
      actions = (
        <RemoveButton
          access={canWrite}
          label={t('loadManagement.removeStation')}
          onClick={() => {
            removeStation.reset();
            setRemoveOpen(true);
          }}
        />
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
          <EditButton
            access={canWrite}
            label={t('common.edit')}
            onClick={() => {
              setTransformerEditOpen(true);
            }}
          />
          <RemoveButton
            access={canWrite}
            label={t('common.delete')}
            onClick={() => {
              transformerDelete.reset();
              setTransformerDeleteOpen(true);
            }}
          />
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
          <EditButton
            access={canWrite}
            label={t('common.edit')}
            onClick={() => {
              setPanelEditOpen(true);
            }}
          />
          <CreateButton
            access={canWrite}
            label={t('loadManagement.addCircuit')}
            variant="outline"
            onClick={() => {
              setAddCircuitOpen(true);
            }}
          />
          <CreateButton
            access={canWrite}
            label={t('loadManagement.addSubPanel')}
            variant="outline"
            onClick={() => {
              setAddSubPanelOpen(true);
            }}
          />
          <CreateButton
            access={canWrite}
            label={t('loadManagement.addUnmanagedLoad')}
            variant="outline"
            onClick={() => {
              setAddPanelLoadOpen(true);
            }}
          />
          <RemoveButton
            access={canWrite}
            label={t('common.delete')}
            onClick={() => {
              setPanelDeleteOpen(true);
            }}
          />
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
    body = <CircuitFacts circuit={circuit} panel={panel} />;
    if (canWrite) {
      actions = (
        <>
          <EditButton
            access={canWrite}
            label={t('common.edit')}
            onClick={() => {
              setCircuitEditOpen(true);
            }}
          />
          <CreateButton
            access={canWrite}
            label={t('loadManagement.addStation')}
            variant="outline"
            onClick={() => {
              setAssignOpen(true);
            }}
          />
          <CreateButton
            access={canWrite}
            label={t('loadManagement.addUnmanagedLoad')}
            variant="outline"
            onClick={() => {
              setAddCircuitLoadOpen(true);
            }}
          />
          <RemoveButton
            access={canWrite}
            label={t('common.delete')}
            onClick={() => {
              setCircuitDeleteOpen(true);
            }}
          />
        </>
      );
    }
  } else if (selection.kind === 'unit') {
    const station = stations.find((s) => s.id === selection.stationId);
    if (station == null) return notFound;
    return (
      <UnitCard
        siteId={siteId}
        station={station}
        unitId={selection.id}
        canWrite={canWrite}
        unitsWithoutRatings={unitsWithoutRatings}
        onSelect={onSelect}
      />
    );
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
          <EditButton
            access={canWrite}
            label={t('common.edit')}
            onClick={() => {
              setUnmanagedEditLoad(load);
            }}
          />
          <RemoveButton
            access={canWrite}
            label={t('common.delete')}
            onClick={() => {
              setUnmanagedDeleteLoad(load);
            }}
          />
        </>
      );
    }
  }

  // The arrows on every transformer, panel, circuit and station header; an unmanaged load has none.
  const siblingNav =
    selection.kind === 'unmanaged' ? null : (
      <SiblingNavButtons
        siblings={infrastructureSiblings(selection, hierarchy, stations, transformers)}
        current={selection}
        onSelect={onSelect}
      />
    );
  const panelNode = panelId != null ? findNode(hierarchy, panelId) : null;
  const circuit = circuitId != null ? findCircuit(hierarchy, circuitId) : null;
  const selectedStation = stationId != null ? stations.find((s) => s.id === stationId) : null;
  const transformer =
    transformerId != null ? transformers.find((tx) => tx.id === transformerId) : null;

  return (
    <Card data-testid="infrastructure-detail">
      <CardHeader
        variant="actions"
        actionsPosition="wrap"
        title={title}
        actionsClassName="empty:hidden"
        actions={actions}
        titleAside={
          <>
            {siblingNav}
            {badges.map((b) => (
              <Badge
                key={b.testId}
                variant={b.variant}
                className="shrink-0"
                data-testid={b.testId}
                {...(b.title != null ? { title: b.title } : {})}
              >
                {b.label}
              </Badge>
            ))}
            {selectedStation != null && (
              <StationLimitStatusBadge issues={selectedStation.limitStatus} />
            )}
          </>
        }
      />
      <CardContent className="space-y-3">
        {selectedStation != null && (
          <StationLimitStatusMessage issues={selectedStation.limitStatus} />
        )}
        {body}
      </CardContent>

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
          <SaveError>
            {getErrorMessage(transformerDelete.error, t, 'loadManagement.saveFailed')}
          </SaveError>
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
          <SaveError>
            {getErrorMessage(unmanagedDelete.error, t, 'loadManagement.saveFailed')}
          </SaveError>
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
        description={t(
          panelNode != null && flattenPanelNodes(panelNode.childPanels).length > 0
            ? 'loadManagement.confirmDeletePanelWithSubPanels'
            : 'loadManagement.confirmDeletePanel',
        )}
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
          <SaveError>
            {getErrorMessage(removeStation.error, t, 'loadManagement.saveFailed')}
          </SaveError>
        )}
      </ConfirmDialog>
    </Card>
  );
}
