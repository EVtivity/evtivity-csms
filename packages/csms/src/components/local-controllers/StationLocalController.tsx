// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { AlertCircle, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AttachButton } from '@/components/attach-button';
import { DetachButton } from '@/components/detach-button';
import { EntityCombobox } from '@/components/entity-combobox';
import { EntityLink } from '@/components/entity-link';
import { ResetButton } from '@/components/reset-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { FormField } from '@/components/ui/form-field';
import { SaveError } from '@/components/ui/field-error';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { NetworkInterfaceField } from './NetworkInterfaceField';
import { StackLevelNotice } from './StackLevelNotice';
import {
  LOCAL_CONTROLLERS_KEY,
  memberListProblemKey,
  type LocalController,
  type MemberListDelivery,
} from './local-controller-types';

/** The station fields this file reads. */
export interface StationControllerFields {
  id: string;
  siteId: string | null;
  kind?: 'station' | 'local_controller';
  ocppProtocol: string | null;
  securityProfile: number;
  localControllerId?: string | null;
  localControllerStationId?: string | null;
  localControllerReportedAt?: string | null;
  /** The controller reads no highest stack level from it (`StackLevelNotice`). */
  stackLevelUnknown?: boolean;
}

interface EndpointResult {
  endpoint: 'sent' | 'manual';
  lcUrl?: string | null;
  csmsUrl?: string | null;
  memberList?: MemberListDelivery;
  /** Leave only: the station password after the leave. */
  password?: 'rotated' | 'restart_required' | 'change_required' | 'not_applicable';
}

function controllerLabel(controller: LocalController): string {
  return `${controller.stationId} (${controller.dnsName})`;
}

/**
 * The station header action that connects the station through a local
 * controller of its site, or back to the CSMS (plan 8.2). The CSMS stores the
 * membership, sends the controller its member list, and sends an online OCPP
 * 2.x station the new address; an OCPP 1.6 or offline station gets the
 * address shown to enter on the station.
 */
export function StationLocalControllerAction({
  station,
  onChanged,
}: {
  station: StationControllerFields;
  onChanged: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canConfigure = useHasPermission('settings.stationConfig:write');
  const [open, setOpen] = useState(false);
  const [controller, setController] = useState<LocalController | null>(null);
  const controllerId = controller?.id ?? '';
  const [ocppInterface, setOcppInterface] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const isMember = station.localControllerId != null;
  const needsInterface = station.ocppProtocol === 'ocpp2.0.1';

  // Whether the site has a controller to join at all.
  const controllers = useQuery({
    queryKey: [...LOCAL_CONTROLLERS_KEY, 'site', station.siteId, 'count'],
    queryFn: () =>
      api.get<{ total: number }>(
        `/v1/local-controllers?limit=1&siteId=${encodeURIComponent(station.siteId ?? '')}`,
      ),
    enabled: open && !isMember && station.siteId != null,
  });

  const change = useMutation({
    mutationFn: (): Promise<EndpointResult> => {
      const body = needsInterface && ocppInterface !== '' ? { ocppInterface } : {};
      return isMember
        ? api.post<EndpointResult>(
            `/v1/local-controllers/${station.localControllerId ?? ''}/members/${station.id}/remove`,
            body,
          )
        : api.post<EndpointResult>(`/v1/local-controllers/${controllerId}/members`, {
            stationId: station.id,
            ...body,
          });
    },
    onSuccess: (result) => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      onChanged();
      const url = result.lcUrl ?? result.csmsUrl ?? null;
      toast({
        title:
          result.endpoint === 'sent'
            ? t('localControllers.station.sent')
            : url != null
              ? t('localControllers.station.manual', { url })
              : isMember
                ? t('localControllers.station.manualCsms')
                : t('localControllers.station.noAddressYet'),
        variant: 'success',
      });
      const listProblem = memberListProblemKey(result.memberList);
      if (listProblem != null) toast({ title: t(listProblem), variant: 'warning' });
      if (result.password === 'restart_required') {
        toast({ title: t('localControllers.station.passwordRestartRequired'), variant: 'warning' });
      }
      if (result.password === 'change_required') {
        toast({ title: t('localControllers.station.passwordChangeRequired'), variant: 'warning' });
      }
    },
  });

  // Only a station on profile 2 or 3 can be behind a controller, and the
  // network profile command needs the station configuration permission.
  if (station.kind === 'local_controller' || station.siteId == null || !canConfigure) return null;
  if (!isMember && station.securityProfile !== 2 && station.securityProfile !== 3) return null;

  return (
    <>
      {isMember ? (
        <DetachButton
          access="stations:write"
          label={t('localControllers.station.leave')}
          size="header"
          onClick={() => {
            change.reset();
            setSubmitted(false);
            setOpen(true);
          }}
        />
      ) : (
        <AttachButton
          access="stations:write"
          label={t('localControllers.station.join')}
          size="header"
          onClick={() => {
            change.reset();
            setSubmitted(false);
            setOpen(true);
          }}
        />
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={
          isMember
            ? t('localControllers.station.leaveTitle')
            : t('localControllers.station.joinTitle')
        }
        description={
          isMember
            ? t('localControllers.station.leaveDescription')
            : t('localControllers.station.joinDescription')
        }
        confirmLabel={
          isMember ? t('localControllers.station.leave') : t('localControllers.station.join')
        }
        variant="default"
        isPending={change.isPending}
        asForm
        onConfirm={() => {
          setSubmitted(true);
          if (!isMember && controllerId === '') return false;
          if (needsInterface && ocppInterface === '') return false;
          change.mutate();
          return false;
        }}
      >
        {!isMember && (
          <FormField
            id="station-lc"
            label={t('localControllers.station.controller')}
            error={submitted && controllerId === '' ? t('validation.selectRequired') : undefined}
          >
            <EntityCombobox<LocalController>
              id="station-lc"
              value={controllerId}
              valueLabel={controller == null ? null : controllerLabel(controller)}
              onChange={(_id, picked) => {
                setController(picked);
                change.reset();
              }}
              placeholder={
                controllers.data?.total === 0
                  ? t('localControllers.station.noController')
                  : t('localControllers.station.selectController')
              }
              source="/local-controllers"
              queryKey={LOCAL_CONTROLLERS_KEY[0]}
              listPath="/v1/local-controllers"
              listParams={{ siteId: station.siteId }}
              getLabel={controllerLabel}
            />
          </FormField>
        )}
        {needsInterface && (
          <NetworkInterfaceField
            id="station-lc-interface"
            value={ocppInterface}
            onChange={setOcppInterface}
            submitted={submitted}
          />
        )}
        {change.isError && <SaveError error={change.error} />}
      </ConfirmDialog>
    </>
  );
}

/**
 * What the station page says about local controllers: the controller the
 * station connects through, or that it reported a LocalController component
 * without being registered as one (its boots are refused).
 */
export function StationLocalControllerNotice({
  station,
}: {
  station: StationControllerFields;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');
  const [clearOpen, setClearOpen] = useState(false);
  const clear = useMutation({
    mutationFn: () =>
      api.post<{ cleared: boolean }>(
        `/v1/local-controllers/flagged-stations/${station.id}/clear`,
        {},
      ),
    onSuccess: () => {
      setClearOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['stations', station.id] });
      toast({ title: t('localControllers.station.flagCleared'), variant: 'success' });
    },
  });
  if (station.localControllerReportedAt != null && station.kind !== 'local_controller') {
    return (
      <>
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <div className="space-y-2">
            <AlertTitle>{t('localControllers.station.unregisteredTitle')}</AlertTitle>
            <AlertDescription>
              {canWrite
                ? t('localControllers.station.unregisteredDescription')
                : t('localControllers.station.unregisteredDescriptionReadOnly')}
            </AlertDescription>
            <ResetButton
              access="stations:write"
              label={t('localControllers.station.clearFlag')}
              onClick={() => {
                clear.reset();
                setClearOpen(true);
              }}
            />
          </div>
        </Alert>
        <ConfirmDialog
          open={clearOpen}
          onOpenChange={setClearOpen}
          title={t('localControllers.station.clearFlagTitle')}
          description={t('localControllers.station.clearFlagDescription')}
          confirmLabel={t('localControllers.station.clearFlag')}
          isPending={clear.isPending}
          onConfirm={() => {
            clear.mutate();
            return false;
          }}
        >
          {clear.isError && <SaveError error={clear.error} />}
        </ConfirmDialog>
      </>
    );
  }
  if (station.localControllerId == null) return null;
  return (
    <>
      <Alert variant="info">
        <Info className="h-4 w-4" />
        <AlertDescription>
          {t('localControllers.station.memberOf')}{' '}
          <EntityLink
            to={`/local-controllers/${station.localControllerId}`}
            className="text-link hover:underline"
          >
            {station.localControllerStationId ?? t('common.na')}
          </EntityLink>
        </AlertDescription>
      </Alert>
      {station.stackLevelUnknown === true && <StackLevelNotice />}
    </>
  );
}
