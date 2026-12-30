// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Ocpp201NetworkInterface } from '@evtivity/lib/ocpp-version';
import { CheckList, type CheckListItem } from '@/components/ui/check-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { NetworkInterfaceField } from './NetworkInterfaceField';
import {
  stationCertificateKey,
  stationCertificateUrl,
  useDeviceTexts,
  type StationCertificate,
} from './station-certificate';

/**
 * What will happen on one charger before the start of an installation or a renewal, or why it
 * cannot. A connected charger that was never asked is asked when the dialog opens.
 */
export function InstallCertificateDialog({
  stationId,
  certificate,
  onClose,
}: {
  stationId: string;
  certificate: StationCertificate;
  onClose: () => void;
}): React.JSX.Element {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [ocppInterface, setOcppInterface] = useState<Ocpp201NetworkInterface>('Wired0');
  const { device, problem, needsInterface, ocppProtocol } = certificate;
  const t = useDeviceTexts(device.type);
  const renewal = certificate.securityProfile === 3;
  const store = (next: StationCertificate): void => {
    queryClient.setQueryData(stationCertificateKey(stationId), next);
  };

  const ask = useMutation({
    mutationFn: () => api.post<StationCertificate>(`${stationCertificateUrl(stationId)}/check`, {}),
    onSuccess: store,
  });
  const start = useMutation({
    mutationFn: () =>
      api.post<StationCertificate>(
        stationCertificateUrl(stationId),
        needsInterface ? { ocppInterface } : {},
      ),
    onSuccess: (next) => {
      store(next);
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
      toast({
        title: t(
          device.online
            ? 'chargerCertificates.install.started'
            : 'chargerCertificates.install.queued',
        ),
        variant: 'success',
      });
      onClose();
    },
  });

  const { mutate: askNow } = ask;
  const unknown = certificate.support === 'unknown' && device.online && problem == null;
  useEffect(() => {
    if (!unknown) return undefined;
    // Not in the effect itself: React runs it twice in development, and the question goes out once.
    const timer = setTimeout(() => {
      askNow();
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [unknown, askNow]);

  const items: CheckListItem[] =
    problem != null
      ? [
          {
            id: 'problem',
            state: 'problem',
            text: t(
              `chargerCertificates.reason.${problem}` as 'chargerCertificates.reason.blocked',
            ),
          },
        ]
      : [
          supportItem(),
          ...(device.online ? [serverItem()] : []),
          ...(device.online && certificate.charging
            ? [
                {
                  id: 'car',
                  state: 'warning' as const,
                  text: t('chargerCertificates.install.car'),
                },
              ]
            : []),
          ...(device.online
            ? []
            : [
                {
                  id: 'offline',
                  state: 'warning' as const,
                  text: t('chargerCertificates.install.offline'),
                },
              ]),
          ...(needsInterface
            ? [
                {
                  id: 'controller',
                  state: 'warning' as const,
                  text: t('chargerCertificates.install.controller201'),
                },
              ]
            : []),
        ];

  function supportItem(): CheckListItem {
    if (ask.isPending) {
      return { id: 'support', state: 'waiting', text: t('chargerCertificates.install.asking') };
    }
    if (certificate.support === 'supported') {
      return { id: 'support', state: 'ok', text: t('chargerCertificates.install.supported') };
    }
    return {
      id: 'support',
      state: 'warning',
      text: t(
        device.online
          ? 'chargerCertificates.install.noAnswer'
          : 'chargerCertificates.install.askedLater',
      ),
    };
  }

  function serverItem(): CheckListItem {
    return {
      id: 'server',
      state: 'ok',
      text: t(
        certificate.trustsServer
          ? 'chargerCertificates.install.trustsServer'
          : 'chargerCertificates.install.getsRoot',
      ),
    };
  }

  const title = t(
    renewal ? 'chargerCertificates.renewNow' : 'chargerCertificates.installCertificate',
  );
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t(
        renewal ? 'chargerCertificates.install.renewTitle' : 'chargerCertificates.install.title',
        { name: device.name },
      )}
      description={
        problem != null
          ? t('chargerCertificates.install.cannot')
          : renewal
            ? t('chargerCertificates.install.renewDescription')
            : device.type === 'controller'
              ? t('chargerCertificates.install.controllerDescription')
              : t('chargerCertificates.install.description')
      }
      confirmLabel={title}
      closeOnly={problem != null}
      variant="default"
      isPending={start.isPending || ask.isPending}
      onConfirm={() => {
        start.mutate();
        return false;
      }}
    >
      <CheckList aria-label={t('chargerCertificates.install.checks')} items={items} />
      {problem == null && needsInterface && (
        <NetworkInterfaceField value={ocppInterface} onChange={setOcppInterface} />
      )}
      {problem == null && !renewal && (
        <p className="text-sm text-muted-foreground">
          {t(
            ocppProtocol === 'ocpp1.6'
              ? 'chargerCertificates.install.fallback16'
              : 'chargerCertificates.install.fallback',
          )}
        </p>
      )}
      {ask.isError && <SaveError error={ask.error} />}
      {start.isError && <SaveError error={start.error} />}
    </ConfirmDialog>
  );
}
