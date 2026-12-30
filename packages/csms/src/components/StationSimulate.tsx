// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ClearableInput } from '@/components/ui/clearable-input';
import { Select } from '@/components/ui/select';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  FAULT_CODES,
  getValidActions,
  securityEventGroups,
  type FaultCode,
  type FaultMode,
  type SimulateAction,
  CAR_AC_LIMIT_RANGE,
  CAR_DC_LIMIT_RANGE,
  carLimitsFrom,
} from '@/lib/simulate-actions';
import { DriverTokenPicker } from '@/components/DriverTokenPicker';
import { useSimulateAction } from '@/hooks/use-simulate-action';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { SectionHeading } from '@/components/ui/section-heading';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { wholeNumberError } from '@/lib/field-checks';

interface SimEvse {
  evseId: number;
  connectors: Array<{ status: string }>;
}

interface StationSimulateProps {
  stationId: string;
  evseIds: number[];
  evses?: SimEvse[] | undefined;
  isOnline?: boolean | undefined;
  /** The station's OCPP version: picks the security event list (1.6 or 2.x names). */
  ocppProtocol?: string | null | undefined;
}

const FAULT_CODE_LABELS = {
  InternalError: 'simulate.faultCodes.internalError',
  HighTemperature: 'simulate.faultCodes.highTemp',
} as const satisfies Record<FaultCode, string>;

/** The highest EVSE number the EVSE dialogs take. */
const EVSE_ID_MAX = 9999;

interface ActionConfig {
  action: SimulateAction;
  label: string;
  needsEvse: boolean;
  needsToken: boolean;
}

export function StationSimulate({
  stationId,
  evseIds,
  evses,
  isOnline,
  ocppProtocol,
}: StationSimulateProps): React.JSX.Element {
  const { t } = useTranslation();
  const [evseIdText, setEvseIdText] = useState(String(evseIds[0] ?? 1));
  const [evseIdRefused, setEvseIdRefused] = useState(false);
  const selectedEvse = Number(evseIdText);
  const evseIdError =
    wholeNumberError(t, evseIdText, 1, EVSE_ID_MAX) ??
    (evseIds.includes(selectedEvse)
      ? undefined
      : t('simulate.evseUnknown', { evseId: evseIdText }));
  const [idToken, setIdToken] = useState('');
  const [faultMode, setFaultMode] = useState<FaultMode>('end');
  const [faultCode, setFaultCode] = useState<FaultCode>('InternalError');
  const [carAcLimit, setCarAcLimit] = useState('');
  const [carDcLimit, setCarDcLimit] = useState('');
  const [carLimitShown, setCarLimitShown] = useState(false);
  const car = carLimitsFrom(carAcLimit, carDcLimit);
  const eventGroups = securityEventGroups(ocppProtocol);
  // The tamper event is in the 1.6 and the 2.x lists.
  const [eventType, setEventType] = useState<string>('TamperDetectionActivated');
  const [eventTechInfo, setEventTechInfo] = useState('');
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [eventError, setEventError] = useState<string | null>(null);
  const simulate = useSimulateAction(stationId);
  const { activeAction, tokenError } = simulate;

  const evseAction = (action: SimulateAction, needsToken = false): ActionConfig => ({
    action,
    label: t(`simulate.${action}`),
    needsEvse: true,
    needsToken,
  });
  const stationAction = (action: SimulateAction): ActionConfig => ({
    action,
    label: t(`simulate.${action}`),
    needsEvse: false,
    needsToken: false,
  });
  const actions: ActionConfig[] = [
    evseAction('plugIn'),
    evseAction('unplug'),
    evseAction('authorize', true),
    evseAction('startCharging', true),
    evseAction('stopCharging'),
    evseAction('evFull'),
    evseAction('suspendEv'),
    evseAction('suspendEvse'),
    evseAction('resumeCharging'),
    evseAction('injectFault'),
    evseAction('clearFault'),
    stationAction('powerCycle'),
    stationAction('goOffline'),
    stationAction('comeOnline'),
  ];

  const selectedConnectorStatus =
    evses?.find((e) => e.evseId === selectedEvse)?.connectors[0]?.status ?? null;

  // Build the valid-action set. When isOnline is explicitly false, only
  // comeOnline is allowed. When evses data is missing, allow everything.
  let validActions: Set<SimulateAction>;
  let invalidReason: string | null = null;
  if (isOnline === false) {
    validActions = new Set(['comeOnline']);
    invalidReason = t('simulate.stationOffline');
  } else if (selectedConnectorStatus != null) {
    validActions = getValidActions(selectedConnectorStatus);
    invalidReason = t('simulate.invalidForState', { status: selectedConnectorStatus });
  } else {
    validActions = new Set(actions.map((a) => a.action));
  }

  async function handleAction(config: ActionConfig): Promise<void> {
    if (config.needsEvse && evseIdError != null) {
      setEvseIdRefused(true);
      return;
    }
    if (config.action === 'plugIn' && car.invalid != null) {
      setCarLimitShown(true);
      return;
    }
    await simulate.run(config.action, {
      carLimits: car.limits,
      evseId: selectedEvse,
      ...(config.needsToken ? { idToken } : {}),
      faultMode,
      faultCode,
    });
  }

  return (
    <TabPanel title={t('simulate.tab')} bodyClassName="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
        <FormField
          id="sim-evse"
          label={t('simulate.evseId')}
          error={evseIdRefused ? evseIdError : undefined}
        >
          <Input
            id="sim-evse"
            type="number"
            min={1}
            value={evseIdText}
            onChange={(e) => {
              setEvseIdText(e.target.value);
              setEvseIdRefused(false);
            }}
          />
        </FormField>
        <FormField
          id="sim-token"
          label={t('simulate.idToken')}
          as="custom"
          labelClassName="whitespace-nowrap"
        >
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <ClearableInput
                id="sim-token"
                aria-describedby="sim-token-help"
                value={idToken}
                onChange={(v) => {
                  setIdToken(v);
                  simulate.clearTokenError();
                }}
                onClear={() => {
                  simulate.clearTokenError();
                }}
                invalid={tokenError != null}
                clearLabel={t('common.clear')}
              />
            </div>
            <DriverTokenPicker
              simulatorDriverFirst
              onPick={(value) => {
                setIdToken(value);
                simulate.clearTokenError();
              }}
            />
          </div>
          {tokenError != null && <FieldError>{tokenError}</FieldError>}
          <p id="sim-token-help" className="text-xs text-muted-foreground">
            {t('simulate.tokenUsedBy')}
          </p>
        </FormField>
        <FormField id="sim-fault-mode" label={t('simulate.faultMode')}>
          <Select
            id="sim-fault-mode"
            value={faultMode}
            onChange={(e) => {
              setFaultMode(e.target.value === 'suspend' ? 'suspend' : 'end');
            }}
          >
            <option value="end">{t('simulate.faultModeEnd')}</option>
            <option value="suspend">{t('simulate.faultModeSuspend')}</option>
          </Select>
        </FormField>
        <FormField id="sim-fault-code" label={t('simulate.faultType')}>
          <Select
            id="sim-fault-code"
            value={faultCode}
            onChange={(e) => {
              const next = FAULT_CODES.find((c) => c === e.target.value);
              if (next != null) setFaultCode(next);
            }}
          >
            {FAULT_CODES.map((code) => (
              <option key={code} value={code}>
                {t(FAULT_CODE_LABELS[code])}
              </option>
            ))}
          </Select>
        </FormField>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
        <FormField
          id="sim-car-ac-limit"
          label={t('simulate.carAcLimit')}
          help={t('simulate.carAcLimitHelp')}
          error={
            carLimitShown && car.invalid === 'ac'
              ? t('simulate.carLimitRange', {
                  min: CAR_AC_LIMIT_RANGE[0],
                  max: CAR_AC_LIMIT_RANGE[1],
                })
              : undefined
          }
        >
          <Input
            id="sim-car-ac-limit"
            type="number"
            inputMode="decimal"
            min={CAR_AC_LIMIT_RANGE[0]}
            max={CAR_AC_LIMIT_RANGE[1]}
            step="any"
            value={carAcLimit}
            onChange={(e) => {
              setCarAcLimit(e.target.value);
              setCarLimitShown(false);
            }}
          />
        </FormField>
        <FormField
          id="sim-car-dc-limit"
          label={t('simulate.carDcLimit')}
          help={t('simulate.carDcLimitHelp')}
          error={
            carLimitShown && car.invalid === 'dc'
              ? t('simulate.carLimitRange', {
                  min: CAR_DC_LIMIT_RANGE[0],
                  max: CAR_DC_LIMIT_RANGE[1],
                })
              : undefined
          }
        >
          <Input
            id="sim-car-dc-limit"
            type="number"
            inputMode="decimal"
            min={CAR_DC_LIMIT_RANGE[0]}
            max={CAR_DC_LIMIT_RANGE[1]}
            step="any"
            value={carDcLimit}
            onChange={(e) => {
              setCarDcLimit(e.target.value);
              setCarLimitShown(false);
            }}
          />
        </FormField>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
        {actions.map((config) => {
          const isLoading = activeAction === config.action && simulate.isPending;
          const isInvalidForState = !validActions.has(config.action);
          const disabled = simulate.isPending || isInvalidForState;
          // The spinner is absolutely positioned over invisible text so the
          // label stays in the DOM and the button width doesn't shift on click.
          const button = (
            <Button
              key={config.action}
              variant="outline"
              disabled={disabled}
              onClick={() => {
                void handleAction(config);
              }}
              size="wrap"
              className="relative w-full min-w-0"
            >
              <ButtonPendingLabel pending={isLoading}>{config.label}</ButtonPendingLabel>
            </Button>
          );
          if (isInvalidForState && invalidReason != null) {
            return (
              <DisabledWithReason key={config.action} reason={invalidReason} className="w-full">
                {button}
              </DisabledWithReason>
            );
          }
          return <div key={config.action}>{button}</div>;
        })}
      </div>

      <div className="space-y-3 border-t pt-4" data-testid="sim-security-event">
        <SectionHeading title={t('simulate.securityEvent')} />
        <Button
          type="button"
          variant="outline"
          disabled={simulate.isPending || isOnline === false}
          onClick={() => {
            setEventError(null);
            setEventDialogOpen(true);
          }}
        >
          {t('simulate.sendSecurityEvent')}
        </Button>
      </div>

      <ConfirmDialog
        open={eventDialogOpen}
        onOpenChange={(open) => {
          setEventDialogOpen(open);
          if (!open) setEventError(null);
        }}
        title={t('simulate.sendSecurityEvent')}
        description={t('simulate.securityEventDescription')}
        confirmLabel={t('common.send')}
        variant="default"
        asForm
        isPending={activeAction === 'securityEvent' && simulate.isPending}
        onConfirm={() => {
          setEventError(null);
          void simulate.run('securityEvent', {
            evseId: selectedEvse,
            securityEvent: { type: eventType, techInfo: eventTechInfo },
            onSent: () => {
              setEventDialogOpen(false);
            },
            onFailed: (message) => {
              setEventError(message);
            },
          });
          return false;
        }}
      >
        <FormField
          id="sim-security-event-type"
          label={t('simulate.securityEventType')}
          help={t('simulate.securityEventOcppType', { type: eventType })}
        >
          <Select
            id="sim-security-event-type"
            value={eventType}
            onChange={(e) => {
              setEventType(e.target.value);
            }}
          >
            {eventGroups.map((group) => (
              <optgroup key={group.severity} label={t(`severity.${group.severity}`)}>
                {group.types.map((type) => (
                  <option key={type} value={type}>
                    {t(`simulate.securityEvents.${type}`, { defaultValue: type })}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </FormField>
        <FormField id="sim-security-event-tech-info" label={t('simulate.securityEventTechInfo')}>
          <Input
            id="sim-security-event-tech-info"
            maxLength={255}
            value={eventTechInfo}
            onChange={(e) => {
              setEventTechInfo(e.target.value);
            }}
          />
        </FormField>
        {eventError != null && <SaveError>{eventError}</SaveError>}
      </ConfirmDialog>
    </TabPanel>
  );
}
