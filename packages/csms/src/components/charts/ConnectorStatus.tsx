// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MaxPowerKindHint } from '@/components/station/MaxPowerKindHint';
import { useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ExternalLink,
  Info,
  SquarePen,
  Plus,
  Trash2,
} from 'lucide-react';
import { ConnectorStatusBadge } from '@/components/ConnectorStatusBadge';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TabPanel } from '@/components/ui/tab-panel';
import { useStationFaults } from '@/hooks/use-station-faults';
import { stationFaultText } from '@/lib/station-fault-text';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { EmptyState } from '@/components/ui/content-state';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { DecimalInput } from '@/components/ui/decimal-input';
import {
  formatConnectorCurrentAmps,
  formatConnectorPowerKw,
  ratingField,
} from '@/lib/connector-rating';
import {
  CONNECTOR_CURRENT_AMPS_DECIMALS,
  CONNECTOR_POWER_KW_DECIMALS,
} from '@evtivity/lib/connector-power';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useTranslation } from 'react-i18next';
import { ActionMenu, type ActionMenuItem } from '@/components/ui/action-menu';
import { PlugInIconButton } from '@/components/plug-in-icon-button';
import { RefreshIconButton } from '@/components/refresh-icon-button';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { RetireIconButton } from '@/components/retire-icon-button';
import { RestoreIconButton } from '@/components/restore-icon-button';
import { StopIconButton } from '@/components/stop-icon-button';
import { UnplugIconButton } from '@/components/unplug-icon-button';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';
import { guestChargeUrl } from '@/lib/guest-charge-url';
import { usePortalBaseUrl } from '@/hooks/use-portal-base-url';
import { api } from '@/lib/api';
import { Select } from '@/components/ui/select';
import { isOcpp2x } from '@evtivity/lib/ocpp-version';
import { useCanSendOcppCommand } from '@/lib/ocpp-command-access';
import { useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import { orderedUnits, type StationUnit } from '@/lib/station-units';
import { StationUnitTree } from '@/components/station/StationUnitTree';
import { StationCreateUnitButton } from '@/components/station/station-unit-actions';
import { useConnectorTypeLabel } from '@/hooks/use-connector-type-label';
import { CardSection } from '@/components/ui/card-section';
import { FormField } from '@/components/ui/form-field';

// Connector types grouped by region for the create/edit dropdowns. Tesla is
// dropped because NACS is the same connector. The options show the shared
// display names (`useConnectorTypeLabel`: "J1772", "Type 2", "Other") and
// submit the stored values ("Type1", "Type2", "Unknown"); only the region
// headers are translated here.
type ConnectorRegion = 'northAmerican' | 'european' | 'universal';
const CONNECTOR_TYPE_GROUPS: ReadonlyArray<{
  region: ConnectorRegion;
  types: readonly string[];
}> = [
  { region: 'northAmerican', types: ['Type1', 'CCS1', 'NACS'] },
  { region: 'european', types: ['Type2', 'CCS2'] },
  { region: 'universal', types: ['CHAdeMO', 'GBT', 'Unknown'] },
];

function ConnectorTypeOptions(): React.JSX.Element {
  const { t } = useTranslation();
  const typeLabel = useConnectorTypeLabel();
  const regionLabel: Record<ConnectorRegion, string> = {
    northAmerican: t('stations.connectorRegionNorthAmerican'),
    european: t('stations.connectorRegionEuropean'),
    universal: t('stations.connectorRegionUniversal'),
  };
  return (
    <>
      {CONNECTOR_TYPE_GROUPS.map((group) => (
        <optgroup key={group.region} label={regionLabel[group.region]}>
          {group.types.map((value) => (
            <option key={value} value={value}>
              {typeLabel(value)}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

interface Connector {
  connectorId: number;
  connectorType: string | null;
  maxPowerKw: number | null;
  maxCurrentAmps: number | null;
  status: string;
  autoCreated?: boolean;
  isIdling?: boolean;
  retiredAt?: string | null;
}

interface Evse {
  evseId: number;
  status: string;
  autoCreated?: boolean;
  retiredAt?: string | null;
  unitId?: string | null;
  unitName?: string | null;
  connectors: Connector[];
}

interface ConnectorStatusProps {
  /** The station's EVSEs; undefined while they load. */
  data: Evse[] | undefined;
  isLoading?: boolean;
  isError?: boolean;
  /** The units could not be read: the tab shows the error, not a grid without units. */
  unitsError?: boolean;
  onRetry?: () => void;
  stationId: string;
  stationOcppId: string;
  ocppProtocol: string | null;
  isOnline: boolean;
  isSimulator: boolean;
  /** The station's units (physical charger boxes); none keeps the plain EVSE grid. */
  units?: StationUnit[] | undefined;
  /** Uses Station Units: off hides Create Unit, the unit cards and the unit choice. */
  usesUnits?: boolean | undefined;
  /** The station status and reason the unit badges follow (station-level states). */
  stationStatus?: string | undefined;
  statusReason?: string | null | undefined;
}

interface ConnectorFormRow {
  connectorId: string;
  connectorType: string;
  maxPowerKw: string;
  maxCurrentAmps: string;
}

export function ConnectorStatus({
  data: evses,
  isLoading = false,
  isError = false,
  unitsError = false,
  onRetry,
  stationId,
  stationOcppId,
  ocppProtocol,
  isOnline,
  isSimulator,
  units: loadedUnits = [],
  usesUnits = false,
  stationStatus = 'unknown',
  statusReason = null,
}: ConnectorStatusProps): React.JSX.Element {
  // A station with the switch off has no units; never show the unit controls for it.
  const units = usesUnits ? loadedUnits : [];
  const { t } = useTranslation();
  const typeLabel = useConnectorTypeLabel();
  const portalBaseUrl = usePortalBaseUrl();
  const data = evses ?? [];
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [refreshingEvseId, setRefreshingEvseId] = useState<number | null>(null);
  const [stopSessionEvseId, setStopSessionEvseId] = useState<number | null>(null);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [simActionEvseId, setSimActionEvseId] = useState<number | null>(null);
  const [simAction, setSimAction] = useState<'plugIn' | 'unplug' | null>(null);

  const simActionMutation = useMutation({
    mutationFn: ({ action, evseId }: { action: 'plugIn' | 'unplug'; evseId: number }) =>
      api.post<{ commandId: string }>(`/v1/css/actions/${action}`, {
        stationId: stationOcppId,
        evseId,
      }),
    onSuccess: (_data, variables) => {
      toast({
        variant: 'success',
        title: t(
          variables.action === 'plugIn' ? 'stations.simPlugInSent' : 'stations.simUnplugSent',
        ),
      });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'connectors'] });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'stations.simActionFailed'),
      });
    },
    onSettled: () => {
      setSimActionEvseId(null);
      setSimAction(null);
    },
  });

  const refreshStatusMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (evseId: number) =>
      api.post<{ status: string | null; error?: string }>(
        `/v1/stations/${stationId}/evses/${String(evseId)}/refresh-status`,
        {},
      ),
    onSettled: () => {
      setRefreshingEvseId(null);
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'connectors'] });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
    },
  });

  // Stopping a session needs sessions:write as well.
  const canStopSession = useCanSendOcppCommand()('RequestStopTransaction');
  const stopSessionMutation = useMutation({
    mutationFn: (evseId: number) =>
      api.post<{ sessionId: string; transactionId: string }>(
        `/v1/stations/${stationId}/evses/${String(evseId)}/stop-active-session`,
        {},
      ),
    onSuccess: () => {
      toast({ variant: 'success', title: t('stations.stopSessionDispatched') });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'connectors'] });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
    },
    onError: (err: unknown) => {
      const code = (err as { body?: { code?: string } }).body?.code;
      if (code === 'NO_ACTIVE_SESSION') {
        toast({ variant: 'warning', title: t('stations.noActiveSession') });
      } else {
        // STATION_OFFLINE (the stop is queued for the reconnect), STATION_TIMEOUT, ...
        toast({
          variant: 'destructive',
          title: getErrorMessage(err, t, 'stations.stopSessionFailed'),
        });
      }
    },
    onSettled: () => {
      setStopSessionEvseId(null);
      setStopConfirmOpen(false);
    },
  });

  // Add EVSE dialog
  const [addEvseOpen, setAddEvseOpen] = useState(false);
  const [newEvseId, setNewEvseId] = useState('');
  // The unit the new EVSE goes into ('' is No Unit). Offered only while the
  // station has units; set after the create through the unit route, the only
  // writer of an EVSE's unit.
  const [newEvseUnitId, setNewEvseUnitId] = useState('');
  const canWriteStations = useHasPermission('stations:write');
  // Refreshing a status sends a station command: the role ceiling must allow station writes.
  const canRefreshStatus = useRoleCeilingAllows('stations:write');
  const showUnitField = canWriteStations && usesUnits && units.length > 0;
  const [newEvseConnector, setNewEvseConnector] = useState<ConnectorFormRow>({
    connectorId: '1',
    connectorType: 'CCS2',
    maxPowerKw: '',
    maxCurrentAmps: '',
  });

  // Add Connector dialog
  const [addConnectorOpen, setAddConnectorOpen] = useState(false);
  const [addConnectorEvseId, setAddConnectorEvseId] = useState(0);
  const [newConnector, setNewConnector] = useState<ConnectorFormRow>({
    connectorId: '',
    connectorType: 'CCS2',
    maxPowerKw: '',
    maxCurrentAmps: '',
  });

  // Edit EVSE dialog
  const [editEvseOpen, setEditEvseOpen] = useState(false);
  const [editEvseId, setEditEvseId] = useState(0);
  const [editConnectors, setEditConnectors] = useState<ConnectorFormRow[]>([]);

  // Delete confirmations
  const [deleteEvseOpen, setDeleteEvseOpen] = useState(false);
  const [deleteEvseId, setDeleteEvseId] = useState(0);
  const [deleteConnectorOpen, setDeleteConnectorOpen] = useState(false);
  const [deleteConnectorTarget, setDeleteConnectorTarget] = useState({ evseId: 0, connectorId: 0 });

  // Retire (confirmed) and restore: out of service with history kept.
  const [retireTarget, setRetireTarget] = useState<{
    evseId: number;
    connectorId?: number;
  } | null>(null);

  // A refused EVSE or connector change (duplicate number, a plug in use, an
  // EVSE with charging history) is shown by `meta: { errorToast: true }`.
  const invalidateConnectors = {
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'connectors'] });
    },
  };

  const createEvseMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (body: {
      evseId: number;
      connectors: {
        connectorId: number;
        connectorType: string;
        maxPowerKw: number;
        maxCurrentAmps?: number;
      }[];
    }) => api.post(`/v1/stations/${stationId}/evses`, body),
    ...invalidateConnectors,
  });

  // A refused unit assignment keeps the new EVSE: it shows under EVSEs Without a Unit.
  const assignNewEvseUnitMutation = useMutation({
    mutationFn: ({ evseId, unitId }: { evseId: number; unitId: string }) =>
      api.put(`/v1/stations/${stationId}/evses/${String(evseId)}/unit`, { unitId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'units'] });
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'connectors'] });
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: t('stationUnits.evseCreatedWithoutUnit'),
        description: getErrorMessage(err, t),
      });
    },
  });

  const updateEvseMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: ({
      evseId,
      connectors,
    }: {
      evseId: number;
      connectors: {
        connectorId: number;
        connectorType?: string;
        maxPowerKw?: number;
        maxCurrentAmps?: number;
      }[];
    }) => api.patch(`/v1/stations/${stationId}/evses/${String(evseId)}`, { connectors }),
    ...invalidateConnectors,
  });

  const addConnectorMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: ({
      evseId,
      ...body
    }: {
      evseId: number;
      connectorId: number;
      connectorType: string;
      maxPowerKw: number;
      maxCurrentAmps?: number;
    }) => api.post(`/v1/stations/${stationId}/evses/${String(evseId)}/connectors`, body),
    ...invalidateConnectors,
  });

  const deleteEvseMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (evseId: number) => api.delete(`/v1/stations/${stationId}/evses/${String(evseId)}`),
    ...invalidateConnectors,
  });

  function retirePath(target: { evseId: number; connectorId?: number }): string {
    const evsePath = `/v1/stations/${stationId}/evses/${String(target.evseId)}`;
    return target.connectorId != null
      ? `${evsePath}/connectors/${String(target.connectorId)}`
      : evsePath;
  }

  const retireMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (target: { evseId: number; connectorId?: number }) =>
      api.post(`${retirePath(target)}/retire`, {}),
    ...invalidateConnectors,
  });

  const restoreMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (target: { evseId: number; connectorId?: number }) =>
      api.post(`${retirePath(target)}/restore`, {}),
    ...invalidateConnectors,
  });

  const deleteConnectorMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: ({ evseId, connectorId }: { evseId: number; connectorId: number }) =>
      api.delete(
        `/v1/stations/${stationId}/evses/${String(evseId)}/connectors/${String(connectorId)}`,
      ),
    ...invalidateConnectors,
  });

  function handleAddEvse(e: React.SyntheticEvent): void {
    e.preventDefault();
    const evseId = Number(newEvseId);
    const unitId =
      showUnitField && units.some((u) => u.id === newEvseUnitId) ? newEvseUnitId : null;
    createEvseMutation.mutate(
      {
        evseId,
        connectors: [
          {
            connectorId: Number(newEvseConnector.connectorId),
            connectorType: newEvseConnector.connectorType,
            maxPowerKw: Number(newEvseConnector.maxPowerKw),
            ...(newEvseConnector.maxCurrentAmps
              ? { maxCurrentAmps: Number(newEvseConnector.maxCurrentAmps) }
              : {}),
          },
        ],
      },
      {
        onSuccess: () => {
          if (unitId != null) assignNewEvseUnitMutation.mutate({ evseId, unitId });
          setAddEvseOpen(false);
          setNewEvseId('');
          setNewEvseUnitId('');
          setNewEvseConnector({
            connectorId: '1',
            connectorType: 'CCS2',
            maxPowerKw: '',
            maxCurrentAmps: '',
          });
        },
      },
    );
  }

  function handleAddConnector(e: React.SyntheticEvent): void {
    e.preventDefault();
    addConnectorMutation.mutate(
      {
        evseId: addConnectorEvseId,
        connectorId: Number(newConnector.connectorId),
        connectorType: newConnector.connectorType,
        maxPowerKw: Number(newConnector.maxPowerKw),
        ...(newConnector.maxCurrentAmps
          ? { maxCurrentAmps: Number(newConnector.maxCurrentAmps) }
          : {}),
      },
      {
        onSuccess: () => {
          setAddConnectorOpen(false);
          setNewConnector({
            connectorId: '',
            connectorType: 'CCS2',
            maxPowerKw: '',
            maxCurrentAmps: '',
          });
        },
      },
    );
  }

  function handleEditEvse(e: React.SyntheticEvent): void {
    e.preventDefault();
    updateEvseMutation.mutate(
      {
        evseId: editEvseId,
        connectors: editConnectors.map((c) => ({
          connectorId: Number(c.connectorId),
          connectorType: c.connectorType,
          maxPowerKw: Number(c.maxPowerKw),
          ...(c.maxCurrentAmps ? { maxCurrentAmps: Number(c.maxCurrentAmps) } : {}),
        })),
      },
      {
        onSuccess: () => {
          setEditEvseOpen(false);
        },
      },
    );
  }

  function openEditEvse(evse: Evse): void {
    setEditEvseId(evse.evseId);
    setEditConnectors(
      evse.connectors.map((c) => ({
        connectorId: String(c.connectorId),
        connectorType: c.connectorType ?? 'CCS2',
        maxPowerKw: ratingField(c.maxPowerKw, CONNECTOR_POWER_KW_DECIMALS),
        maxCurrentAmps: ratingField(c.maxCurrentAmps, CONNECTOR_CURRENT_AMPS_DECIMALS),
      })),
    );
    setEditEvseOpen(true);
  }

  function openAddConnector(evseId: number): void {
    setAddConnectorEvseId(evseId);
    setNewConnector({ connectorId: '', connectorType: 'CCS2', maxPowerKw: '', maxCurrentAmps: '' });
    setAddConnectorOpen(true);
  }

  const IN_USE_STATUSES = [
    'occupied',
    'charging',
    'preparing',
    'ev_connected',
    'suspended_ev',
    'suspended_evse',
    'idle',
    'discharging',
  ];

  function hasInUseConnector(evse: Evse): boolean {
    return evse.connectors.some((c) => IN_USE_STATUSES.includes(c.status));
  }

  // The rare actions of an EVSE: they are in its menu, by name.
  function evseMenuItems(evse: Evse): ActionMenuItem[] {
    const inUse = hasInUseConnector(evse);
    const items: ActionMenuItem[] = [
      {
        key: 'guest',
        label: t('stations.openGuestCharger'),
        icon: ExternalLink,
        href: guestChargeUrl(portalBaseUrl, stationOcppId, evse.evseId),
      },
    ];
    if (!canWriteStations) return items;
    if (ocppProtocol !== 'ocpp1.6') {
      items.push({
        key: 'add-connector',
        label: t('stations.addConnector'),
        icon: Plus,
        onSelect: () => {
          openAddConnector(evse.evseId);
        },
      });
    }
    items.push({
      key: 'edit',
      label: t('stations.editEvse'),
      icon: SquarePen,
      onSelect: () => {
        openEditEvse(evse);
      },
    });
    items.push(
      evse.retiredAt != null
        ? {
            key: 'restore',
            label: t('stations.restoreEvse'),
            icon: ArchiveRestore,
            disabled: restoreMutation.isPending,
            onSelect: () => {
              restoreMutation.mutate({ evseId: evse.evseId });
            },
          }
        : {
            key: 'retire',
            label: t('stations.retireEvse'),
            icon: Archive,
            disabled: inUse,
            reason: t('stations.cannotRetireOccupied'),
            onSelect: () => {
              setRetireTarget({ evseId: evse.evseId });
            },
          },
      {
        key: 'delete',
        label: t('stations.deleteEvse'),
        icon: Trash2,
        tone: 'destructive',
        disabled: inUse,
        reason: t('stations.cannotDeleteOccupied'),
        onSelect: () => {
          setDeleteEvseId(evse.evseId);
          setDeleteEvseOpen(true);
        },
      },
    );
    return items;
  }

  const faults = useStationFaults(stationId);
  const timezone = useUserTimezone();

  // One EVSE card, shown in the plain grid or under its unit.
  const renderEvseCard = (evse: Evse): React.JSX.Element => (
    <CardSection key={evse.evseId} className="space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{t('charts.evse', { id: evse.evseId })}</span>
          {evse.autoCreated === true && (
            <Badge variant="outline" className="text-xs font-normal">
              {t('stations.autoCreated')}
            </Badge>
          )}
          {evse.retiredAt != null && (
            <Badge variant="secondary" className="text-xs font-normal">
              {t('stations.retired')}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {canRefreshStatus && (
            <RefreshIconButton
              onClick={() => {
                setRefreshingEvseId(evse.evseId);
                refreshStatusMutation.mutate(evse.evseId);
              }}
              disabled={!isOnline}
              isPending={refreshingEvseId === evse.evseId}
              title={
                isOnline
                  ? t('stations.refreshConnectorStatus')
                  : t('stations.stationOfflineCannotRefresh')
              }
            />
          )}
          {isSimulator && (
            <>
              <PlugInIconButton
                access="stations:write"
                onClick={() => {
                  setSimActionEvseId(evse.evseId);
                  setSimAction('plugIn');
                  simActionMutation.mutate({ action: 'plugIn', evseId: evse.evseId });
                }}
                disabled={!isOnline}
                isPending={
                  simActionMutation.isPending &&
                  simActionEvseId === evse.evseId &&
                  simAction === 'plugIn'
                }
                title={isOnline ? t('stations.simPlugIn') : t('stations.stationOfflineCannotSim')}
              />
              <UnplugIconButton
                access="stations:write"
                onClick={() => {
                  setSimActionEvseId(evse.evseId);
                  setSimAction('unplug');
                  simActionMutation.mutate({ action: 'unplug', evseId: evse.evseId });
                }}
                disabled={!isOnline}
                isPending={
                  simActionMutation.isPending &&
                  simActionEvseId === evse.evseId &&
                  simAction === 'unplug'
                }
                title={isOnline ? t('stations.simUnplug') : t('stations.stationOfflineCannotSim')}
              />
            </>
          )}
          {canStopSession && (
            <StopIconButton
              access={canStopSession}
              onClick={() => {
                setStopSessionEvseId(evse.evseId);
                setStopConfirmOpen(true);
              }}
              disabled={!isOnline}
              isPending={stopSessionMutation.isPending && stopSessionEvseId === evse.evseId}
              title={
                isOnline ? t('stations.stopActiveSession') : t('stations.stationOfflineCannotStop')
              }
            />
          )}
          <ActionMenu
            label={t('stations.evseActions', { id: evse.evseId })}
            testId={`evse-actions-${String(evse.evseId)}`}
            items={evseMenuItems(evse)}
          />
        </div>
      </div>
      {evse.connectors.length > 0 ? (
        <div className="space-y-2">
          {evse.connectors.some((c) => c.status === 'faulted') &&
            faults
              .filter((fault) => fault.evseId === evse.evseId)
              .map((fault) => (
                <Alert key={fault.evseId} variant="destructive">
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                  <AlertDescription data-testid="evse-fault">
                    {stationFaultText(fault, t)}
                    {', '}
                    {formatDateTime(fault.faultedAt, timezone)}
                  </AlertDescription>
                </Alert>
              ))}
          {evse.connectors.map((conn) => (
            <div
              key={conn.connectorId}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">
                  {t('charts.connector', { id: conn.connectorId })}
                </span>
                {conn.connectorType != null && (
                  <span className="text-muted-foreground">({typeLabel(conn.connectorType)})</span>
                )}
                {conn.autoCreated === true && (
                  <Badge variant="outline" className="text-xs font-normal">
                    {t('stations.autoCreated')}
                  </Badge>
                )}
                {conn.retiredAt != null && (
                  <Badge variant="secondary" className="text-xs font-normal">
                    {t('stations.retired')}
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {conn.maxPowerKw != null ? (
                  <span className="text-muted-foreground">
                    {t('charts.powerValue', {
                      value: formatConnectorPowerKw(conn.maxPowerKw),
                    })}
                  </span>
                ) : (
                  <Tooltip content={t('stations.maxPowerUnknownHint')}>
                    <Badge variant="warning" className="text-xs font-normal">
                      {t('stations.maxPowerUnknown')}
                    </Badge>
                  </Tooltip>
                )}
                {conn.maxCurrentAmps != null && (
                  <span className="text-muted-foreground">
                    {t('charts.currentValue', {
                      value: formatConnectorCurrentAmps(conn.maxCurrentAmps),
                    })}
                  </span>
                )}
                <ConnectorStatusBadge status={conn.status} isIdling={conn.isIdling} />
                {evse.retiredAt == null &&
                  (conn.retiredAt != null ? (
                    <RestoreIconButton
                      access="stations:write"
                      onClick={() => {
                        restoreMutation.mutate({
                          evseId: evse.evseId,
                          connectorId: conn.connectorId,
                        });
                      }}
                      disabled={restoreMutation.isPending}
                      title={t('stations.restoreConnector')}
                    />
                  ) : (
                    <RetireIconButton
                      access="stations:write"
                      disabled={IN_USE_STATUSES.includes(conn.status)}
                      onClick={() => {
                        setRetireTarget({
                          evseId: evse.evseId,
                          connectorId: conn.connectorId,
                        });
                      }}
                      title={
                        IN_USE_STATUSES.includes(conn.status)
                          ? t('stations.cannotRetireOccupied')
                          : t('stations.retireConnector')
                      }
                    />
                  ))}
                <RemoveIconButton
                  access="stations:write"
                  disabled={IN_USE_STATUSES.includes(conn.status)}
                  onClick={() => {
                    setDeleteConnectorTarget({
                      evseId: evse.evseId,
                      connectorId: conn.connectorId,
                    });
                    setDeleteConnectorOpen(true);
                  }}
                  title={
                    IN_USE_STATUSES.includes(conn.status)
                      ? t('stations.cannotDeleteOccupied')
                      : t('stations.deleteConnector')
                  }
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState>{t('charts.noConnectors')}</EmptyState>
      )}
    </CardSection>
  );

  return (
    <TabPanel
      title={t('stations.evseConnectorsTab')}
      isLoading={isLoading}
      isError={(isError && evses == null) || unitsError}
      onRetry={onRetry}
      actions={
        <div className="flex flex-wrap gap-2 sm:flex-nowrap">
          {usesUnits && <StationCreateUnitButton stationId={stationId} />}
          <CreateButton
            access="stations:write"
            label={t('stations.addEvse')}
            onClick={() => {
              if (ocppProtocol === 'ocpp1.6') {
                setNewEvseConnector((prev) => ({ ...prev, connectorId: newEvseId }));
              }
              setAddEvseOpen(true);
            }}
          />
        </div>
      }
    >
      <Alert variant="info" className="mb-4">
        <Info className="h-4 w-4" />
        <AlertDescription>
          {ocppProtocol === 'ocpp1.6'
            ? t('charts.ocpp16EvseNote')
            : isOcpp2x(ocppProtocol)
              ? t('charts.ocpp21EvseNote')
              : t('charts.evseProtocolNote')}
        </AlertDescription>
      </Alert>
      {data.length === 0 ? (
        <EmptyState>{t('charts.noEvsesConfigured')}</EmptyState>
      ) : (
        <StationUnitTree
          stationId={stationId}
          evses={data}
          units={units}
          station={{ status: stationStatus, statusReason, isOnline }}
          renderEvse={renderEvseCard}
        />
      )}

      {/* Add EVSE Dialog */}
      <Dialog open={addEvseOpen} onOpenChange={setAddEvseOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('stations.addEvse')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAddEvse} className="space-y-4">
            <FormField id="new-evse-id" label={t('stations.evseIdLabel')}>
              <Input
                id="new-evse-id"
                type="number"
                min="1"
                required
                value={newEvseId}
                onChange={(e) => {
                  setNewEvseId(e.target.value);
                  // A 1.6 EVSE holds only the connector with its own number.
                  if (ocppProtocol === 'ocpp1.6') {
                    const value = e.target.value;
                    setNewEvseConnector((prev) => ({ ...prev, connectorId: value }));
                  }
                }}
              />
            </FormField>
            <FormField id="new-evse-conn-id" label={t('stations.connectorIdLabel')}>
              <Input
                id="new-evse-conn-id"
                type="number"
                min="1"
                required
                value={newEvseConnector.connectorId}
                disabled={ocppProtocol === 'ocpp1.6'}
                onChange={(e) => {
                  setNewEvseConnector((prev) => ({ ...prev, connectorId: e.target.value }));
                }}
              />
            </FormField>
            <FormField id="new-evse-conn-type" label={t('stations.connectorType')}>
              <Select
                id="new-evse-conn-type"
                value={newEvseConnector.connectorType}
                onChange={(e) => {
                  setNewEvseConnector((prev) => ({ ...prev, connectorType: e.target.value }));
                }}
              >
                <option value="">— Select one —</option>
                <ConnectorTypeOptions />
              </Select>
            </FormField>
            <FormField id="new-evse-conn-power" label={t('stations.maxPower')} as="custom">
              <DecimalInput
                id="new-evse-conn-power"
                decimalScale={CONNECTOR_POWER_KW_DECIMALS}
                required
                value={newEvseConnector.maxPowerKw}
                onChange={(value) => {
                  setNewEvseConnector((prev) => ({ ...prev, maxPowerKw: value }));
                }}
              />
              <MaxPowerKindHint connectorType={newEvseConnector.connectorType} />
            </FormField>
            <FormField id="new-evse-conn-current" label={t('stations.maxCurrent')}>
              <DecimalInput
                id="new-evse-conn-current"
                decimalScale={CONNECTOR_CURRENT_AMPS_DECIMALS}
                value={newEvseConnector.maxCurrentAmps}
                onChange={(value) => {
                  setNewEvseConnector((prev) => ({ ...prev, maxCurrentAmps: value }));
                }}
              />
            </FormField>
            {showUnitField && (
              <FormField id="new-evse-unit" label={t('stationUnits.unit')}>
                <Select
                  id="new-evse-unit"
                  value={newEvseUnitId}
                  onChange={(e) => {
                    setNewEvseUnitId(e.target.value);
                  }}
                >
                  <option value="">{t('stationUnits.noUnit')}</option>
                  {orderedUnits(units).map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setAddEvseOpen(false);
                }}
              />
              <CreateButton
                access="stations:write"
                label={t('common.create')}
                type="submit"
                disabled={createEvseMutation.isPending}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Connector Dialog */}
      <Dialog open={addConnectorOpen} onOpenChange={setAddConnectorOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('stations.addConnector')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAddConnector} className="space-y-4">
            <FormField id="add-conn-id" label={t('stations.connectorIdLabel')}>
              <Input
                id="add-conn-id"
                type="number"
                min="1"
                required
                value={newConnector.connectorId}
                onChange={(e) => {
                  setNewConnector((prev) => ({ ...prev, connectorId: e.target.value }));
                }}
              />
            </FormField>
            <FormField id="add-conn-type" label={t('stations.connectorType')}>
              <Select
                id="add-conn-type"
                value={newConnector.connectorType}
                onChange={(e) => {
                  setNewConnector((prev) => ({ ...prev, connectorType: e.target.value }));
                }}
              >
                <option value="">— Select one —</option>
                <ConnectorTypeOptions />
              </Select>
            </FormField>
            <FormField id="add-conn-power" label={t('stations.maxPower')} as="custom">
              <DecimalInput
                id="add-conn-power"
                decimalScale={CONNECTOR_POWER_KW_DECIMALS}
                required
                value={newConnector.maxPowerKw}
                onChange={(value) => {
                  setNewConnector((prev) => ({ ...prev, maxPowerKw: value }));
                }}
              />
              <MaxPowerKindHint connectorType={newConnector.connectorType} />
            </FormField>
            <FormField id="add-conn-current" label={t('stations.maxCurrent')}>
              <DecimalInput
                id="add-conn-current"
                decimalScale={CONNECTOR_CURRENT_AMPS_DECIMALS}
                value={newConnector.maxCurrentAmps}
                onChange={(value) => {
                  setNewConnector((prev) => ({ ...prev, maxCurrentAmps: value }));
                }}
              />
            </FormField>
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setAddConnectorOpen(false);
                }}
              />
              <CreateButton
                access="stations:write"
                label={t('common.create')}
                type="submit"
                disabled={addConnectorMutation.isPending}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit EVSE Dialog */}
      <Dialog open={editEvseOpen} onOpenChange={setEditEvseOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('stations.editEvse')} - {t('charts.evse', { id: editEvseId })}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleEditEvse} className="space-y-4">
            {editConnectors.map((c, i) => (
              <CardSection key={c.connectorId} className="space-y-2 p-3">
                <p className="text-sm font-medium">
                  {t('charts.connector', { id: c.connectorId })}
                </p>
                <div className="grid grid-cols-3 gap-2 items-start">
                  <FormField
                    id={`edit-type-${String(i)}`}
                    label={t('stations.connectorType')}
                    compact
                  >
                    <Select
                      id={`edit-type-${String(i)}`}
                      value={c.connectorType}
                      onChange={(e) => {
                        const idx = i;
                        setEditConnectors((prev) =>
                          prev.map((item, j) =>
                            j === idx ? { ...item, connectorType: e.target.value } : item,
                          ),
                        );
                      }}
                    >
                      <option value="">— Select one —</option>
                      <ConnectorTypeOptions />
                    </Select>
                  </FormField>
                  <FormField
                    id={`edit-power-${String(i)}`}
                    label={t('stations.maxPower')}
                    as="custom"
                    compact
                  >
                    <DecimalInput
                      id={`edit-power-${String(i)}`}
                      decimalScale={CONNECTOR_POWER_KW_DECIMALS}
                      required
                      value={c.maxPowerKw}
                      onChange={(value) => {
                        const idx = i;
                        setEditConnectors((prev) =>
                          prev.map((item, j) =>
                            j === idx ? { ...item, maxPowerKw: value } : item,
                          ),
                        );
                      }}
                    />
                    <MaxPowerKindHint connectorType={c.connectorType} />
                  </FormField>
                  <FormField
                    id={`edit-current-${String(i)}`}
                    label={t('stations.maxCurrent')}
                    compact
                  >
                    <DecimalInput
                      id={`edit-current-${String(i)}`}
                      decimalScale={CONNECTOR_CURRENT_AMPS_DECIMALS}
                      value={c.maxCurrentAmps}
                      onChange={(value) => {
                        const idx = i;
                        setEditConnectors((prev) =>
                          prev.map((item, j) =>
                            j === idx ? { ...item, maxCurrentAmps: value } : item,
                          ),
                        );
                      }}
                    />
                  </FormField>
                </div>
              </CardSection>
            ))}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setEditEvseOpen(false);
                }}
              />
              <SaveButton access="stations:write" isPending={updateEvseMutation.isPending} />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Retire confirmation */}
      <ConfirmDialog
        open={retireTarget != null}
        onOpenChange={(open) => {
          if (!open) setRetireTarget(null);
        }}
        title={
          retireTarget?.connectorId != null
            ? t('stations.retireConnector')
            : t('stations.retireEvse')
        }
        description={
          retireTarget?.connectorId != null
            ? t('stations.confirmRetireConnector', { id: retireTarget.connectorId })
            : t('stations.confirmRetireEvse', { id: retireTarget?.evseId ?? '' })
        }
        confirmLabel={t('stations.retire')}
        isPending={retireMutation.isPending}
        onConfirm={() => {
          if (retireTarget != null) {
            retireMutation.mutate(retireTarget, {
              onSettled: () => {
                setRetireTarget(null);
              },
            });
          }
          return false;
        }}
      />

      {/* Delete EVSE Confirmation */}
      <ConfirmDialog
        open={deleteEvseOpen}
        onOpenChange={setDeleteEvseOpen}
        title={t('stations.deleteEvse')}
        description={t('stations.confirmDeleteEvse', { id: deleteEvseId })}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          deleteEvseMutation.mutate(deleteEvseId);
        }}
      />

      {/* Delete Connector Confirmation */}
      <ConfirmDialog
        open={deleteConnectorOpen}
        onOpenChange={setDeleteConnectorOpen}
        title={t('stations.deleteConnector')}
        description={t('stations.confirmDeleteConnector', {
          id: deleteConnectorTarget.connectorId,
        })}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        onConfirm={() => {
          deleteConnectorMutation.mutate(deleteConnectorTarget);
        }}
      />

      {/* Stop active session confirmation */}
      <ConfirmDialog
        open={stopConfirmOpen}
        onOpenChange={(open) => {
          if (stopSessionMutation.isPending && !open) return;
          setStopConfirmOpen(open);
        }}
        title={t('stations.stopActiveSession')}
        description={t('stations.confirmStopActiveSession', {
          evseId: stopSessionEvseId ?? '',
        })}
        confirmLabel={t('stations.stopActiveSession')}
        variant="destructive"
        isPending={stopSessionMutation.isPending}
        onConfirm={() => {
          if (stopSessionEvseId != null) {
            stopSessionMutation.mutate(stopSessionEvseId);
          }
          return false;
        }}
      />
    </TabPanel>
  );
}
