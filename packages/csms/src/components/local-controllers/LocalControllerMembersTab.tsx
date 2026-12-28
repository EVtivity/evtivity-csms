// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ocppVersionLabel } from '@/lib/ocpp-version';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TabPanel } from '@/components/ui/tab-panel';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import { SaveError } from '@/components/ui/field-error';
import { StatusDot } from '@/components/ui/status-dot';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AttachButton } from '@/components/attach-button';
import { useToast } from '@/components/ui/toast';
import { useCanOpenPath } from '@/navigation/route-access';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import {
  LOCAL_CONTROLLERS_KEY,
  type LocalControllerDetail,
  type LocalControllerMember,
} from './local-controller-types';

/**
 * The member stations of a controller. Add Member joins a station of the
 * controller's site (the same flow as the station page action); a member
 * leaves from its station page.
 */
export function LocalControllerMembersTab({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canJoin =
    useHasPermission('stations:write') && useHasPermission('settings.stationConfig:write');
  const [stationId, setStationId] = useState('');

  const eligible = useQuery({
    queryKey: [...LOCAL_CONTROLLERS_KEY, controller.id, 'eligible'],
    queryFn: () =>
      api.get<LocalControllerMember[]>(`/v1/local-controllers/${controller.id}/eligible-stations`),
    enabled: canJoin,
  });

  const join = useMutation({
    mutationFn: () =>
      api.post<{ endpoint: 'sent' | 'manual'; lcUrl: string | null }>(
        `/v1/local-controllers/${controller.id}/members`,
        { stationId },
      ),
    onSuccess: (result) => {
      setStationId('');
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      toast({
        title:
          result.endpoint === 'sent'
            ? t('localControllers.station.sent')
            : result.lcUrl != null
              ? t('localControllers.station.manual', { url: result.lcUrl })
              : t('localControllers.station.noAddressYet'),
        variant: 'success',
      });
    },
  });

  return (
    <TabPanel
      title={t('localControllers.detail.tabs.members')}
      description={t('localControllers.members.description')}
    >
      {canJoin && (
        <form
          noValidate
          className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (stationId !== '') join.mutate();
          }}
        >
          <FormField
            id="lc-add-member"
            label={t('localControllers.members.station')}
            help={t('localControllers.members.listedHint')}
            className="min-w-0 sm:w-80"
          >
            <Select
              id="lc-add-member"
              value={stationId}
              onChange={(e) => {
                setStationId(e.target.value);
                join.reset();
              }}
            >
              <option value="">
                {eligible.data?.length === 0
                  ? t('localControllers.members.noEligible')
                  : t('localControllers.members.selectStation')}
              </option>
              {eligible.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.stationId}
                </option>
              ))}
            </Select>
          </FormField>
          <AttachButton
            access={['stations:write', 'settings.stationConfig:write']}
            type="submit"
            variant="default"
            label={t('localControllers.members.add')}
            disabled={stationId === '' || join.isPending}
            onClick={() => undefined}
          />
        </form>
      )}
      {join.isError && <SaveError error={join.error} />}
      {controller.members.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">
          {t('localControllers.members.none')}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('localControllers.members.columns.station')}</TableHead>
                <TableHead>{t('localControllers.members.columns.status')}</TableHead>
                <TableHead>{t('localControllers.members.columns.protocol')}</TableHead>
                <TableHead>{t('localControllers.members.columns.securityProfile')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {controller.members.map((member) => {
                const path = `/stations/${member.id}`;
                return (
                  <TableRow
                    key={member.id}
                    data-testid={`member-row-${member.id}`}
                    className={canOpen(path) ? 'cursor-pointer' : undefined}
                    onClick={
                      canOpen(path)
                        ? () => {
                            void navigate(path);
                          }
                        : undefined
                    }
                  >
                    <TableCell className="font-medium text-link" data-testid="row-click-target">
                      {member.stationId}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <span className="flex items-center gap-2">
                        <StatusDot tone={member.isOnline ? 'success' : 'muted'} size="md" />
                        {member.isOnline
                          ? t('localControllers.online')
                          : controller.isOnline
                            ? t('localControllers.offline')
                            : t('status.offlineViaLocalController')}
                      </span>
                    </TableCell>
                    <TableCell>{ocppVersionLabel(member.ocppProtocol) ?? t('common.na')}</TableCell>
                    <TableCell>{member.securityProfile}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </TabPanel>
  );
}
