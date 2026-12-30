// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useCallback } from 'react';
import { useParams } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useMutation } from '@tanstack/react-query';
import { tryParseJson } from '@evtivity/lib/safe-json';
import { useTranslation, Trans } from 'react-i18next';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CommandResult } from '@/components/CommandResult';
import { DriverTokenPicker } from '@/components/DriverTokenPicker';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useOcppSchema } from '@/hooks/use-ocpp-schema';
import {
  resolveFields,
  formValuesToPayload,
  formToPayloadJson,
  payloadToFormValues,
  validateFormValues,
  validatePayload,
} from '@/lib/ocpp-schema';
import type { ResolvedField, ValidationErrors } from '@/lib/ocpp-schema';
import type { CommandResponse } from '@/lib/ocpp-command-result';
import { CSMS_ACTIONS, CSMS_ACTIONS_16, CSMS_ACTIONS_201 } from '@/lib/ocpp-command-actions';
import { SchemaForm } from '@/components/SchemaForm';
import { byName, OCPP_21_VARIABLES, OCPP_16_KEYS } from '@/lib/ocpp-variables';
import { LoadingLogo } from '@/components/loading-logo';
import { newOcppRequestId } from '@/lib/ocpp-request-id';
import { isFirmwareUrl } from '@evtivity/lib/firmware-campaign';
import { zonedInputToIso } from '@evtivity/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { useCanSendOcppCommand } from '@/lib/ocpp-command-access';
import { stoppedByUnreadableDate } from '@/lib/unreadable-date';
import {
  FirmwareSignatureFields,
  firmwareSignaturePayload,
  getFirmwareSignatureErrors,
  type FirmwareSignatureValue,
} from '@/components/FirmwareSignatureFields';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { Textarea } from '@/components/ui/textarea';
import { ProgressLine } from '@/components/ui/progress-line';
import { SectionHeading } from '@/components/ui/section-heading';
import { FormField } from '@/components/ui/form-field';

const RESET_TYPES = ['Immediate', 'OnIdle'] as const;

const RESET_TYPES_16 = ['Hard', 'Soft'] as const;

// Quick actions that materially affect station state and need an explicit
// operator confirmation before dispatch. Reset wipes runtime state and
// drops active sessions; ChangeAvailability can disable a revenue-
// generating EVSE; ClearCache forces every cached idToken to re-authorize.
const DESTRUCTIVE_QUICK_ACTIONS: ReadonlySet<string> = new Set([
  'Reset',
  'ChangeAvailability',
  'ClearCache',
]);

const ID_TOKEN_TYPES = [
  'Central',
  'eMAID',
  'ISO14443',
  'ISO15693',
  'KeyCode',
  'Local',
  'MacAddress',
  'NoAuthorization',
] as const;

const TRIGGER_MESSAGE_TYPES = [
  'BootNotification',
  'Heartbeat',
  'MeterValues',
  'StatusNotification',
  'FirmwareStatusNotification',
  'LogStatusNotification',
  'TransactionEvent',
  'SignChargingStationCertificate',
  'PublishFirmwareStatusNotification',
] as const;

const TRIGGER_MESSAGE_TYPES_16 = [
  'BootNotification',
  'DiagnosticsStatusNotification',
  'FirmwareStatusNotification',
  'Heartbeat',
  'MeterValues',
  'StatusNotification',
] as const;

interface StationCommandsProps {
  stationId: string;
  ocppProtocol: string | null;
  /** A Local Controller is updated on its own page: the API refuses UpdateFirmware for it. */
  isLocalController?: boolean;
}

type QuickAction =
  | 'Reset'
  | 'ChangeAvailability'
  | 'UnlockConnector'
  | 'RequestStartTransaction'
  | 'RequestStopTransaction'
  | 'TriggerMessage'
  | 'ClearCache'
  | 'GetVariables'
  | 'SetVariables'
  | 'UpdateFirmware'
  | 'GetLog';

type QuickAction16 =
  | 'Reset'
  | 'ChangeAvailability'
  | 'UnlockConnector'
  | 'RemoteStartTransaction'
  | 'RemoteStopTransaction'
  | 'TriggerMessage'
  | 'ClearCache'
  | 'GetConfiguration'
  | 'ChangeConfiguration'
  | 'UpdateFirmware'
  | 'GetDiagnostics';

interface FormState {
  resetType: string;
  operationalStatus: string;
  evseId: string;
  connectorId: string;
  /** OCPP 1.6 ChangeAvailability for the whole station (connector 0). */
  wholeStation: boolean;
  idToken: string;
  idTokenType: string;
  transactionId: string;
  triggerMessage: string;
  componentName: string;
  variableName: string;
  variableValue: string;
  attributeType: string;
  firmwareUrl: string;
  retrieveDateTime: string;
  configKey: string;
  configValue: string;
  getConfigKey: string;
  firmwareRetries: string;
  firmwareRetryInterval: string;
  firmwareSigningCertificate: string;
  firmwareSignature: string;
  /** GetLog: what to upload. */
  logType: string;
  /** GetLog and GetDiagnostics: the folder the station uploads to. */
  logUrl: string;
}

const INITIAL_FORM: FormState = {
  resetType: 'Immediate',
  operationalStatus: 'Operative',
  evseId: '',
  connectorId: '',
  wholeStation: false,
  idToken: '',
  idTokenType: 'Central',
  transactionId: '',
  triggerMessage: 'BootNotification',
  componentName: '',
  variableName: '',
  variableValue: '',
  attributeType: 'Actual',
  firmwareUrl: '',
  retrieveDateTime: '',
  configKey: '',
  configValue: '',
  getConfigKey: '',
  firmwareRetries: '',
  firmwareRetryInterval: '',
  firmwareSigningCertificate: '',
  firmwareSignature: '',
  logType: 'DiagnosticsLog',
  logUrl: '',
};

function firmwareSigning(form: FormState): FirmwareSignatureValue {
  return { signingCertificate: form.firmwareSigningCertificate, signature: form.firmwareSignature };
}

/** The number typed in a field, or nothing while it is empty. */
function numberOf(value: string): number | undefined {
  return value === '' ? undefined : Number(value);
}

/** The ISO time of a date and time field, or nothing while it is empty. */
function isoOf(value: string, timezone: string): string | undefined {
  return value === '' ? undefined : zonedInputToIso(value, timezone);
}

/** The payload without the fields the operator left empty. */
function filled(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

/**
 * A signed firmware update for a 1.6 station is a SignedUpdateFirmware (1.6
 * Security Whitepaper), which has the 2.1 UpdateFirmware payload shape.
 */
function buildSignedUpdateFirmware16(form: FormState, timezone: string): Record<string, unknown> {
  const p: Record<string, unknown> = {
    requestId: newOcppRequestId(),
    firmware: {
      location: form.firmwareUrl,
      ...filled({ retrieveDateTime: isoOf(form.retrieveDateTime, timezone) }),
      ...firmwareSignaturePayload(firmwareSigning(form)),
    },
  };
  if (form.firmwareRetries !== '') p['retries'] = Number(form.firmwareRetries);
  if (form.firmwareRetryInterval !== '') p['retryInterval'] = Number(form.firmwareRetryInterval);
  return p;
}

function isSignedUpdate(form: FormState): boolean {
  return Object.keys(firmwareSignaturePayload(firmwareSigning(form))).length > 0;
}

/** The OCPP action and payload a quick command sends on the station's OCPP version. */
function quickCommand(
  action: QuickAction | QuickAction16,
  form: FormState,
  is16: boolean,
  timezone: string,
): { action: string; payload: Record<string, unknown> } {
  if (!is16) return { action, payload: buildPayload(action as QuickAction, form, timezone) };
  if (action === 'UpdateFirmware' && isSignedUpdate(form)) {
    return { action: 'SignedUpdateFirmware', payload: buildSignedUpdateFirmware16(form, timezone) };
  }
  return { action, payload: buildPayload16(action as QuickAction16, form, timezone) };
}

/** True when the schema wants the field at this path (`evse.id` only when `evse` is wanted). */
function isRequiredField(fields: ResolvedField[], path: string): boolean {
  const [name, ...rest] = path.split('.');
  const found = fields.find((candidate) => candidate.name === name);
  if (found?.required !== true) return false;
  if (rest.length === 0) return true;
  if (found.arrayItemFields != null) {
    return isRequiredField(found.arrayItemFields, rest.slice(1).join('.'));
  }
  return isRequiredField(found.objectFields ?? [], rest.join('.'));
}

/** The schema errors of a quick command, without the empty strings OCPP allows. */
function quickCommandErrors(
  action: string,
  payload: Record<string, unknown>,
  fields: ResolvedField[],
  form: FormState,
): ValidationErrors {
  const errors = validatePayload(payload, fields);
  // An empty value clears a variable or key on the station.
  if (form.variableValue === '') delete errors['setVariableData.0.attributeValue'];
  if (form.configValue === '') delete errors['value'];
  // A session without authorization carries an empty token (OCPP 2.1, NoAuthorization).
  if (form.idTokenType === 'NoAuthorization') delete errors['idToken.idToken'];
  // The API takes only a URL a station can download from.
  if (
    (action === 'UpdateFirmware' || action === 'SignedUpdateFirmware') &&
    form.firmwareUrl !== '' &&
    !isFirmwareUrl(form.firmwareUrl)
  ) {
    errors['location' in payload ? 'location' : 'firmware.location'] ??= {
      key: 'validation.firmwareUrl',
    };
  }
  return errors;
}

const INITIAL_FORM_16: FormState = {
  ...INITIAL_FORM,
  resetType: 'Hard',
};

const ATTRIBUTE_TYPES = ['Actual', 'Target', 'MinSet', 'MaxSet'] as const;

// Standardized OCPP 2.1 component names
const OCPP_COMPONENTS = Object.keys(OCPP_21_VARIABLES).sort(byName);

// All unique variable names across all components (used when no component is selected)
const ALL_VARIABLES = [...new Set(Object.values(OCPP_21_VARIABLES).flat())].sort(byName);

function buildPayload(
  action: QuickAction,
  form: FormState,
  timezone: string,
): Record<string, unknown> {
  switch (action) {
    case 'Reset':
      return { type: form.resetType };
    case 'ChangeAvailability': {
      const p: Record<string, unknown> = { operationalStatus: form.operationalStatus };
      if (form.evseId !== '') p['evse'] = { id: Number(form.evseId) };
      return p;
    }
    case 'UnlockConnector':
      return filled({
        evseId: numberOf(form.evseId),
        connectorId: numberOf(form.connectorId),
      });
    case 'RequestStartTransaction': {
      const p: Record<string, unknown> = {
        remoteStartId: Math.floor(Math.random() * 2147483647),
        idToken: { idToken: form.idToken, type: form.idTokenType },
      };
      if (form.evseId !== '') p['evseId'] = Number(form.evseId);
      return p;
    }
    case 'RequestStopTransaction':
      return { transactionId: form.transactionId };
    case 'TriggerMessage': {
      const p: Record<string, unknown> = { requestedMessage: form.triggerMessage };
      if (form.evseId !== '') p['evse'] = { id: Number(form.evseId) };
      return p;
    }
    case 'ClearCache':
      return {};
    case 'GetVariables':
      return {
        getVariableData: [
          {
            attributeType: form.attributeType,
            component: { name: form.componentName },
            variable: { name: form.variableName },
          },
        ],
      };
    case 'SetVariables':
      return {
        setVariableData: [
          {
            attributeType: form.attributeType,
            component: { name: form.componentName },
            variable: { name: form.variableName },
            attributeValue: form.variableValue,
          },
        ],
      };
    case 'UpdateFirmware':
      return {
        firmware: {
          location: form.firmwareUrl,
          ...filled({ retrieveDateTime: isoOf(form.retrieveDateTime, timezone) }),
          ...firmwareSignaturePayload(firmwareSigning(form)),
        },
        requestId: newOcppRequestId(),
      };
    case 'GetLog':
      return {
        logType: form.logType,
        requestId: newOcppRequestId(),
        log: { remoteLocation: form.logUrl.trim() },
      };
  }
}

function buildPayload16(
  action: QuickAction16,
  form: FormState,
  timezone: string,
): Record<string, unknown> {
  switch (action) {
    case 'Reset':
      return { type: form.resetType };
    case 'ChangeAvailability': {
      return filled({
        connectorId: form.wholeStation ? 0 : numberOf(form.connectorId),
        type: form.operationalStatus,
      });
    }
    case 'UnlockConnector':
      return filled({ connectorId: numberOf(form.connectorId) });
    case 'RemoteStartTransaction': {
      const p: Record<string, unknown> = { idTag: form.idToken };
      if (form.connectorId !== '') p['connectorId'] = Number(form.connectorId);
      return p;
    }
    case 'RemoteStopTransaction':
      return filled({ transactionId: numberOf(form.transactionId) });
    case 'TriggerMessage': {
      const p: Record<string, unknown> = { requestedMessage: form.triggerMessage };
      if (form.connectorId !== '') p['connectorId'] = Number(form.connectorId);
      return p;
    }
    case 'ClearCache':
      return {};
    case 'GetConfiguration': {
      if (form.getConfigKey !== '') {
        return { key: [form.getConfigKey] };
      }
      return {};
    }
    case 'ChangeConfiguration':
      return { key: form.configKey, value: form.configValue };
    case 'UpdateFirmware': {
      const p = filled({
        location: form.firmwareUrl,
        retrieveDate: isoOf(form.retrieveDateTime, timezone),
      });
      if (form.firmwareRetries !== '') p['retries'] = Number(form.firmwareRetries);
      if (form.firmwareRetryInterval !== '')
        p['retryInterval'] = Number(form.firmwareRetryInterval);
      return p;
    }
    case 'GetDiagnostics':
      return { location: form.logUrl.trim() };
  }
}

const QUICK_ACTIONS = [
  { action: 'Reset' as const, labelKey: 'commands.reset' as const },
  { action: 'ChangeAvailability' as const, labelKey: 'commands.changeAvailability' as const },
  { action: 'UnlockConnector' as const, labelKey: 'commands.unlockConnector' as const },
  { action: 'RequestStartTransaction' as const, labelKey: 'commands.startSession' as const },
  { action: 'RequestStopTransaction' as const, labelKey: 'commands.stopSession' as const },
  { action: 'TriggerMessage' as const, labelKey: 'commands.triggerMessage' as const },
  { action: 'ClearCache' as const, labelKey: 'commands.clearCache' as const },
  { action: 'GetVariables' as const, labelKey: 'commands.getVariables' as const },
  { action: 'SetVariables' as const, labelKey: 'commands.setVariables' as const },
  { action: 'UpdateFirmware' as const, labelKey: 'commands.updateFirmware' as const },
  { action: 'GetLog' as const, labelKey: 'commands.getLog' as const },
] satisfies { action: QuickAction; labelKey: string }[];

const QUICK_ACTIONS_16 = [
  { action: 'Reset' as const, labelKey: 'commands.reset' as const },
  { action: 'ChangeAvailability' as const, labelKey: 'commands.changeAvailability' as const },
  { action: 'UnlockConnector' as const, labelKey: 'commands.unlockConnector' as const },
  {
    action: 'RemoteStartTransaction' as const,
    labelKey: 'commands.startSession' as const,
  },
  {
    action: 'RemoteStopTransaction' as const,
    labelKey: 'commands.stopSession' as const,
  },
  { action: 'TriggerMessage' as const, labelKey: 'commands.triggerMessage' as const },
  { action: 'ClearCache' as const, labelKey: 'commands.clearCache' as const },
  { action: 'GetConfiguration' as const, labelKey: 'commands.getConfiguration' as const },
  { action: 'ChangeConfiguration' as const, labelKey: 'commands.changeConfiguration' as const },
  { action: 'UpdateFirmware' as const, labelKey: 'commands.updateFirmware' as const },
  { action: 'GetDiagnostics' as const, labelKey: 'commands.getLog' as const },
] satisfies { action: QuickAction16; labelKey: string }[];

/** The OCPP name of a command, small beside its plain title. */
function OcppActionName({ name }: { name: string }): React.JSX.Element {
  return <span className="text-xs font-normal text-muted-foreground">{name}</span>;
}

type FieldState = (path: string) => { required: boolean; error: string | undefined };

/** The ID token of a started session, with the driver search that fills it. */
/** Where the station uploads its log to: the CSMS stores no log files. */
function LogUploadField({
  id,
  value,
  onChange,
  ...field
}: {
  id: string;
  value: string;
  onChange: (patch: Partial<FormState>) => void;
} & ReturnType<FieldState>): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField id={id} {...field} label={t('commands.logUrl')} help={t('commands.logUrlHint')}>
      <Input
        id={id}
        value={value}
        placeholder="ftp://logs.example.com/stations/"
        onChange={(e) => {
          onChange({ logUrl: e.target.value });
        }}
      />
    </FormField>
  );
}

function StartTokenField({
  id,
  label,
  required,
  error,
  value,
  onChange,
}: {
  id: string;
  label: string;
  required: boolean;
  error: string | undefined;
  value: string;
  onChange: (patch: Partial<FormState>) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      as="custom"
      label={label}
      required={required}
      error={error}
      help={t('commands.pickCardHelp')}
    >
      <div className="flex items-center gap-2">
        <Input
          id={id}
          className="flex-1"
          value={value}
          invalid={error != null}
          aria-describedby={error != null ? `${id}-error ${id}-help` : `${id}-help`}
          onChange={(e) => {
            onChange({ idToken: e.target.value });
          }}
        />
        <DriverTokenPicker
          onPick={(idToken, tokenType) => {
            onChange({ idToken, idTokenType: tokenType });
          }}
        />
      </div>
    </FormField>
  );
}

function QuickActionForm({
  action,
  form,
  onChange,
  field,
  internalStationId,
}: {
  action: QuickAction;
  form: FormState;
  onChange: (patch: Partial<FormState>) => void;
  /** What the OCPP schema says about a payload field: required, and its error. */
  field: FieldState;
  internalStationId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  // A certificate signing trigger needs certificates:write.
  const canSend = useCanSendOcppCommand();
  const triggerTypes = TRIGGER_MESSAGE_TYPES.filter((requestedMessage) =>
    canSend('TriggerMessage', { requestedMessage }),
  );

  switch (action) {
    case 'Reset':
      return (
        <FormField id="reset-type-select" label={t('commands.type')}>
          <Select
            id="reset-type-select"
            value={form.resetType}
            onChange={(e) => {
              onChange({ resetType: e.target.value });
            }}
          >
            {RESET_TYPES.map((rt) => (
              <option key={rt} value={rt}>
                {rt}
              </option>
            ))}
          </Select>
        </FormField>
      );
    case 'ChangeAvailability':
      return (
        <div className="space-y-4">
          <FormField id="operational-status-select" label={t('commands.operationalStatus')}>
            <Select
              id="operational-status-select"
              value={form.operationalStatus}
              onChange={(e) => {
                onChange({ operationalStatus: e.target.value });
              }}
            >
              <option value="Operative">{t('commands.operative')}</option>
              <option value="Inoperative">{t('commands.inoperative')}</option>
            </Select>
          </FormField>
          <FormField
            id="cmd-avail-evse-id"
            {...field('evse.id')}
            label={t('commands.evseIdOptional')}
          >
            <Input
              id="cmd-avail-evse-id"
              type="number"
              value={form.evseId}
              onChange={(e) => {
                onChange({ evseId: e.target.value });
              }}
              placeholder={t('commands.leaveEmptyForStation')}
            />
          </FormField>
        </div>
      );
    case 'UnlockConnector':
      return (
        <div className="space-y-4">
          <FormField id="cmd-unlock-evse-id" {...field('evseId')} label={t('commands.evseId')}>
            <Input
              id="cmd-unlock-evse-id"
              type="number"
              value={form.evseId}
              onChange={(e) => {
                onChange({ evseId: e.target.value });
              }}
            />
          </FormField>
          <FormField
            id="cmd-unlock-connector-id"
            {...field('connectorId')}
            label={t('commands.connectorId')}
          >
            <Input
              id="cmd-unlock-connector-id"
              type="number"
              value={form.connectorId}
              onChange={(e) => {
                onChange({ connectorId: e.target.value });
              }}
            />
          </FormField>
        </div>
      );
    case 'RequestStartTransaction':
      return (
        <div className="space-y-4">
          <StartTokenField
            id="cmd-start-id-token"
            label={t('commands.idToken')}
            {...field('idToken.idToken')}
            value={form.idToken}
            onChange={onChange}
          />
          <FormField
            id="token-type-select"
            {...field('idToken.type')}
            label={t('commands.tokenType')}
          >
            <Select
              id="token-type-select"
              value={form.idTokenType}
              onChange={(e) => {
                onChange({ idTokenType: e.target.value });
              }}
            >
              {/* A picked card can have a type of its own, such as a vehicle id. */}
              {[...new Set([...ID_TOKEN_TYPES, form.idTokenType])].map((tt) => (
                <option key={tt} value={tt}>
                  {tt}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="cmd-start-evse-id"
            {...field('evseId')}
            label={t('commands.evseIdOptional')}
          >
            <Input
              id="cmd-start-evse-id"
              type="number"
              value={form.evseId}
              onChange={(e) => {
                onChange({ evseId: e.target.value });
              }}
            />
          </FormField>
        </div>
      );
    case 'RequestStopTransaction':
      return (
        <FormField
          id="cmd-stop-transaction-id"
          {...field('transactionId')}
          label={t('commands.transactionId')}
        >
          <Input
            id="cmd-stop-transaction-id"
            value={form.transactionId}
            onChange={(e) => {
              onChange({ transactionId: e.target.value });
            }}
          />
        </FormField>
      );
    case 'TriggerMessage':
      return (
        <div className="space-y-4">
          <FormField id="trigger-message-select" label={t('commands.requestedMessage')}>
            <Select
              id="trigger-message-select"
              value={form.triggerMessage}
              onChange={(e) => {
                onChange({ triggerMessage: e.target.value });
              }}
            >
              {triggerTypes.map((tm) => (
                <option key={tm} value={tm}>
                  {tm}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="cmd-trigger-evse-id"
            {...field('evse.id')}
            label={t('commands.evseIdOptional')}
          >
            <Input
              id="cmd-trigger-evse-id"
              type="number"
              value={form.evseId}
              onChange={(e) => {
                onChange({ evseId: e.target.value });
              }}
            />
          </FormField>
        </div>
      );
    case 'ClearCache':
      return <p className="text-sm text-muted-foreground">{t('commands.clearCacheDescription')}</p>;
    case 'GetVariables': {
      const getVarOptions = form.componentName
        ? (OCPP_21_VARIABLES[form.componentName] ?? ALL_VARIABLES)
        : ALL_VARIABLES;
      return (
        <div className="space-y-4">
          <FormField
            id="get-component-name-select"
            {...field('getVariableData.0.component.name')}
            label={t('commands.componentName')}
          >
            <Select
              id="get-component-name-select"
              value={form.componentName}
              onChange={(e) => {
                onChange({ componentName: e.target.value, variableName: '' });
              }}
            >
              <option value="">{t('common.select')}</option>
              {OCPP_COMPONENTS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="get-variable-name-select"
            {...field('getVariableData.0.variable.name')}
            label={t('commands.variableName')}
          >
            <Select
              id="get-variable-name-select"
              value={form.variableName}
              onChange={(e) => {
                onChange({ variableName: e.target.value });
              }}
            >
              <option value="">{t('common.select')}</option>
              {getVarOptions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="get-attribute-type-select" label={t('commands.attributeType')}>
            <Select
              id="get-attribute-type-select"
              value={form.attributeType}
              onChange={(e) => {
                onChange({ attributeType: e.target.value });
              }}
            >
              {ATTRIBUTE_TYPES.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </FormField>
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertDescription>
              <Trans
                i18nKey="commands.customKeyHint"
                components={{
                  configTab: (
                    <EntityLink
                      to={`/stations/${internalStationId}?tab=configurations`}
                      className="font-medium underline"
                    />
                  ),
                }}
              />
            </AlertDescription>
          </Alert>
        </div>
      );
    }
    case 'SetVariables': {
      const setVarOptions = form.componentName
        ? (OCPP_21_VARIABLES[form.componentName] ?? ALL_VARIABLES)
        : ALL_VARIABLES;
      return (
        <div className="space-y-4">
          <FormField
            id="set-component-name-select"
            {...field('setVariableData.0.component.name')}
            label={t('commands.componentName')}
          >
            <Select
              id="set-component-name-select"
              value={form.componentName}
              onChange={(e) => {
                onChange({ componentName: e.target.value, variableName: '' });
              }}
            >
              <option value="">{t('common.select')}</option>
              {OCPP_COMPONENTS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="set-variable-name-select"
            {...field('setVariableData.0.variable.name')}
            label={t('commands.variableName')}
          >
            <Select
              id="set-variable-name-select"
              value={form.variableName}
              onChange={(e) => {
                onChange({ variableName: e.target.value });
              }}
            >
              <option value="">{t('common.select')}</option>
              {setVarOptions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="set-attribute-type-select" label={t('commands.attributeType')}>
            <Select
              id="set-attribute-type-select"
              value={form.attributeType}
              onChange={(e) => {
                onChange({ attributeType: e.target.value });
              }}
            >
              {ATTRIBUTE_TYPES.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="cmd-set-var-value"
            error={field('setVariableData.0.attributeValue').error}
            help={t('commands.emptyValueClears')}
            label={t('commands.value')}
          >
            <Input
              id="cmd-set-var-value"
              value={form.variableValue}
              onChange={(e) => {
                onChange({ variableValue: e.target.value });
              }}
            />
          </FormField>
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertDescription>
              <Trans
                i18nKey="commands.customKeyHint"
                components={{
                  configTab: (
                    <EntityLink
                      to={`/stations/${internalStationId}?tab=configurations`}
                      className="font-medium underline"
                    />
                  ),
                }}
              />
            </AlertDescription>
          </Alert>
        </div>
      );
    }
    case 'UpdateFirmware':
      return (
        <div className="space-y-4">
          <FormField
            id="cmd-fw-url"
            {...field('firmware.location')}
            label={t('commands.firmwareLocationUrl')}
          >
            <Input
              id="cmd-fw-url"
              value={form.firmwareUrl}
              onChange={(e) => {
                onChange({ firmwareUrl: e.target.value });
              }}
              placeholder="https://..."
            />
          </FormField>
          <FormField
            id="cmd-fw-retrieve-dt"
            {...field('firmware.retrieveDateTime')}
            label={t('commands.retrieveDateTime')}
          >
            <DateTimeInput
              id="cmd-fw-retrieve-dt"
              value={form.retrieveDateTime}
              onChange={(next) => {
                onChange({ retrieveDateTime: next });
              }}
            />
          </FormField>
          <FirmwareSignatureFields
            value={firmwareSigning(form)}
            onChange={(v) => {
              onChange({
                firmwareSigningCertificate: v.signingCertificate,
                firmwareSignature: v.signature,
              });
            }}
            idPrefix="cmd-fw"
            errors={getFirmwareSignatureErrors(firmwareSigning(form), t)}
          />
        </div>
      );
    case 'GetLog':
      return (
        <div className="space-y-4">
          <FormField id="cmd-log-type" label={t('commands.logType')}>
            <Select
              id="cmd-log-type"
              value={form.logType}
              onChange={(e) => {
                onChange({ logType: e.target.value });
              }}
            >
              <option value="DiagnosticsLog">{t('commands.logTypes.DiagnosticsLog')}</option>
              <option value="SecurityLog">{t('commands.logTypes.SecurityLog')}</option>
            </Select>
          </FormField>
          <LogUploadField
            id="cmd-log-url"
            {...field('log.remoteLocation')}
            value={form.logUrl}
            onChange={onChange}
          />
        </div>
      );
  }
}

function QuickActionForm16({
  action,
  form,
  onChange,
  field,
  internalStationId,
}: {
  action: QuickAction16;
  form: FormState;
  onChange: (patch: Partial<FormState>) => void;
  /** What the OCPP schema says about a payload field: required, and its error. */
  field: FieldState;
  internalStationId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  // A signed update goes out as SignedUpdateFirmware, whose fields sit under `firmware`.
  const signed = isSignedUpdate(form);

  switch (action) {
    case 'Reset':
      return (
        <FormField id="reset-type-16-select" label={t('commands.type')}>
          <Select
            id="reset-type-16-select"
            value={form.resetType}
            onChange={(e) => {
              onChange({ resetType: e.target.value });
            }}
          >
            {RESET_TYPES_16.map((rt) => (
              <option key={rt} value={rt}>
                {rt}
              </option>
            ))}
          </Select>
        </FormField>
      );
    case 'ChangeAvailability':
      return (
        <div className="space-y-4">
          <FormField id="availability-target-16-select" label={t('commands.appliesTo')}>
            <Select
              id="availability-target-16-select"
              value={form.wholeStation ? 'station' : 'connector'}
              onChange={(e) => {
                onChange({ wholeStation: e.target.value === 'station' });
              }}
            >
              <option value="connector">{t('commands.oneConnector')}</option>
              <option value="station">{t('commands.wholeStation')}</option>
            </Select>
          </FormField>
          {!form.wholeStation && (
            <FormField
              id="cmd16-avail-connector-id"
              {...field('connectorId')}
              label={t('commands.connectorIdRequired')}
            >
              <Input
                id="cmd16-avail-connector-id"
                type="number"
                value={form.connectorId}
                onChange={(e) => {
                  onChange({ connectorId: e.target.value });
                }}
              />
            </FormField>
          )}
          <FormField id="availability-type-16-select" label={t('commands.type')}>
            <Select
              id="availability-type-16-select"
              value={form.operationalStatus}
              onChange={(e) => {
                onChange({ operationalStatus: e.target.value });
              }}
            >
              <option value="Operative">{t('commands.operative')}</option>
              <option value="Inoperative">{t('commands.inoperative')}</option>
            </Select>
          </FormField>
        </div>
      );
    case 'UnlockConnector':
      return (
        <FormField
          id="cmd16-unlock-connector-id"
          {...field('connectorId')}
          label={t('commands.connectorIdRequired')}
        >
          <Input
            id="cmd16-unlock-connector-id"
            type="number"
            value={form.connectorId}
            onChange={(e) => {
              onChange({ connectorId: e.target.value });
            }}
          />
        </FormField>
      );
    case 'RemoteStartTransaction':
      return (
        <div className="space-y-4">
          <StartTokenField
            id="cmd16-start-id-tag"
            label={t('commands.idTag')}
            {...field('idTag')}
            value={form.idToken}
            onChange={onChange}
          />
          <FormField
            id="cmd16-start-connector-id"
            {...field('connectorId')}
            label={t('commands.connectorIdOptional')}
          >
            <Input
              id="cmd16-start-connector-id"
              type="number"
              value={form.connectorId}
              onChange={(e) => {
                onChange({ connectorId: e.target.value });
              }}
            />
          </FormField>
        </div>
      );
    case 'RemoteStopTransaction':
      return (
        <FormField
          id="cmd16-stop-transaction-id"
          {...field('transactionId')}
          label={t('commands.transactionId')}
        >
          <Input
            id="cmd16-stop-transaction-id"
            type="number"
            value={form.transactionId}
            onChange={(e) => {
              onChange({ transactionId: e.target.value });
            }}
          />
        </FormField>
      );
    case 'TriggerMessage':
      return (
        <div className="space-y-4">
          <FormField id="trigger-message-16-select" label={t('commands.requestedMessage')}>
            <Select
              id="trigger-message-16-select"
              value={form.triggerMessage}
              onChange={(e) => {
                onChange({ triggerMessage: e.target.value });
              }}
            >
              {TRIGGER_MESSAGE_TYPES_16.map((tm) => (
                <option key={tm} value={tm}>
                  {tm}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="cmd16-trigger-connector-id"
            {...field('connectorId')}
            label={t('commands.connectorIdOptional')}
          >
            <Input
              id="cmd16-trigger-connector-id"
              type="number"
              value={form.connectorId}
              onChange={(e) => {
                onChange({ connectorId: e.target.value });
              }}
            />
          </FormField>
        </div>
      );
    case 'ClearCache':
      return <p className="text-sm text-muted-foreground">{t('commands.clearCacheDescription')}</p>;
    case 'GetConfiguration':
      return (
        <FormField id="cmd16-get-config-key" label={t('commands.configKeyOptional')} as="custom">
          <Select
            id="cmd16-get-config-key"
            value={form.getConfigKey}
            onChange={(e) => {
              onChange({ getConfigKey: e.target.value });
            }}
          >
            <option value="">{t('commands.allKeys')}</option>
            {OCPP_16_KEYS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertDescription>
              <Trans
                i18nKey="commands.customKeyHint"
                components={{
                  configTab: (
                    <EntityLink
                      to={`/stations/${internalStationId}?tab=configurations`}
                      className="font-medium underline"
                    />
                  ),
                }}
              />
            </AlertDescription>
          </Alert>
        </FormField>
      );
    case 'ChangeConfiguration':
      return (
        <div className="space-y-4">
          <FormField
            id="cmd16-change-config-key"
            {...field('key')}
            label={t('commands.configKey')}
            as="custom"
          >
            <Select
              id="cmd16-change-config-key"
              value={form.configKey}
              onChange={(e) => {
                onChange({ configKey: e.target.value });
              }}
            >
              <option value="">{t('commands.selectKey')}</option>
              {OCPP_16_KEYS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
            <Alert variant="info">
              <Info className="h-4 w-4" />
              <AlertDescription>
                <Trans
                  i18nKey="commands.customKeyHint"
                  components={{
                    configTab: (
                      <EntityLink
                        to={`/stations/${internalStationId}?tab=configurations`}
                        className="font-medium underline"
                      />
                    ),
                  }}
                />
              </AlertDescription>
            </Alert>
          </FormField>
          <FormField
            id="cmd16-change-config-value"
            error={field('value').error}
            help={t('commands.emptyValueClears')}
            label={t('commands.configValue')}
          >
            <Input
              id="cmd16-change-config-value"
              value={form.configValue}
              onChange={(e) => {
                onChange({ configValue: e.target.value });
              }}
            />
          </FormField>
        </div>
      );
    case 'UpdateFirmware':
      return (
        <div className="space-y-4">
          <FormField
            id="cmd16-fw-url"
            {...field(signed ? 'firmware.location' : 'location')}
            label={t('commands.firmwareLocationUrl')}
          >
            <Input
              id="cmd16-fw-url"
              value={form.firmwareUrl}
              onChange={(e) => {
                onChange({ firmwareUrl: e.target.value });
              }}
              placeholder="https://..."
            />
          </FormField>
          <FormField
            id="cmd16-fw-retrieve-dt"
            {...field(signed ? 'firmware.retrieveDateTime' : 'retrieveDate')}
            label={t('commands.retrieveDateTime')}
          >
            <DateTimeInput
              id="cmd16-fw-retrieve-dt"
              value={form.retrieveDateTime}
              onChange={(next) => {
                onChange({ retrieveDateTime: next });
              }}
            />
          </FormField>
          <FormField id="cmd16-fw-retries" {...field('retries')} label={t('commands.retries')}>
            <Input
              id="cmd16-fw-retries"
              type="number"
              value={form.firmwareRetries}
              onChange={(e) => {
                onChange({ firmwareRetries: e.target.value });
              }}
            />
          </FormField>
          <FormField
            id="cmd16-fw-retry-interval"
            {...field('retryInterval')}
            label={t('commands.retryInterval')}
          >
            <Input
              id="cmd16-fw-retry-interval"
              type="number"
              value={form.firmwareRetryInterval}
              onChange={(e) => {
                onChange({ firmwareRetryInterval: e.target.value });
              }}
            />
          </FormField>
          <FirmwareSignatureFields
            value={firmwareSigning(form)}
            onChange={(v) => {
              onChange({
                firmwareSigningCertificate: v.signingCertificate,
                firmwareSignature: v.signature,
              });
            }}
            idPrefix="cmd16-fw"
            errors={getFirmwareSignatureErrors(firmwareSigning(form), t)}
          />
        </div>
      );
    case 'GetDiagnostics':
      return (
        <LogUploadField
          id="cmd16-log-url"
          {...field('location')}
          value={form.logUrl}
          onChange={onChange}
        />
      );
  }
}

export function StationCommands({
  stationId,
  ocppProtocol,
  isLocalController = false,
}: StationCommandsProps): React.JSX.Element {
  const { t } = useTranslation();
  const { id: internalStationId = '' } = useParams<{ id: string }>();
  const is16 = ocppProtocol === 'ocpp1.6';
  const canSend = useCanSendOcppCommand();
  const timezone = useUserTimezone();

  const [activeAction, setActiveAction] = useState<QuickAction | QuickAction16 | null>(null);
  const [form, setForm] = useState<FormState>(is16 ? INITIAL_FORM_16 : INITIAL_FORM);
  const [result, setResult] = useState<CommandResponse | null>(null);
  // Destructive commands prompt for confirmation before firing the mutation
  // so an accidental click cannot wipe station state or disable a revenue-
  // generating EVSE. See DESTRUCTIVE_QUICK_ACTIONS below.
  const [confirmPending, setConfirmPending] = useState(false);

  const [advancedAction, setAdvancedAction] = useState<string>('');
  const [advancedPayload, setAdvancedPayload] = useState('{}');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedResult, setAdvancedResult] = useState<CommandResponse | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [schemaFormValues, setSchemaFormValues] = useState<Record<string, unknown>>({});
  const [validationErrors, setValidationErrors] = useState<ValidationErrors>({});

  const [quickErrorsShown, setQuickErrorsShown] = useState(false);

  const schemaVersion = is16 ? 'ocpp1.6' : ocppProtocol === 'ocpp2.0.1' ? 'ocpp2.0.1' : undefined;
  const {
    data: schemaData,
    isLoading: schemaLoading,
    isLoadingError: schemaError,
  } = useOcppSchema(advancedAction, schemaVersion);
  const resolvedFields = schemaData != null ? resolveFields(schemaData) : [];

  const quick = activeAction != null ? quickCommand(activeAction, form, is16, timezone) : null;
  const quickSchema = useOcppSchema(quick?.action ?? '', schemaVersion);
  const quickFields = quickSchema.data != null ? resolveFields(quickSchema.data) : [];
  const quickErrors =
    quick != null && quickFields.length > 0
      ? quickCommandErrors(quick.action, quick.payload, quickFields, form)
      : {};
  const quickField: FieldState = (path) => ({
    required: isRequiredField(quickFields, path),
    error: quickErrorsShown ? translateIssues(quickErrors)[path] : undefined,
  });

  // Form to JSON: the payload the form would send, or the schema's minimal
  // payload while the form is empty.
  const syncFormToJson = useCallback(() => {
    if (schemaData != null) {
      setAdvancedPayload(formToPayloadJson(schemaFormValues, schemaData, timezone));
    }
  }, [schemaFormValues, schemaData, timezone]);

  const syncJsonToForm = useCallback(() => {
    // Keep the current form values when the JSON is invalid.
    const parsed = tryParseJson(advancedPayload);
    if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      setSchemaFormValues(
        payloadToFormValues(parsed as Record<string, unknown>, resolvedFields, timezone),
      );
    }
  }, [advancedPayload, resolvedFields, timezone]);

  const mutation = useMutation({
    mutationFn: (params: { action: string; payload: Record<string, unknown> }) => {
      const version = is16 ? 'v16' : 'v21';
      return api.post<CommandResponse>(`/v1/ocpp/commands/${version}/${params.action}`, {
        stationId,
        ...params.payload,
      });
    },
    onSuccess: (data) => {
      setResult(data);
    },
    onError: (err: unknown) => {
      const body = (err as { body?: CommandResponse }).body;
      if (body?.status != null) {
        setResult(body);
      } else {
        setResult({
          status: 'error',
          stationId,
          action: activeAction ?? advancedAction,
          error: getErrorMessage(err, t),
        });
      }
    },
  });

  const advancedMutation = useMutation({
    mutationFn: (params: { action: string; payload: Record<string, unknown> }) => {
      const version = is16 ? 'v16' : 'v21';
      return api.post<CommandResponse>(`/v1/ocpp/commands/${version}/${params.action}`, {
        stationId,
        ...params.payload,
      });
    },
    onSuccess: (data) => {
      setAdvancedResult(data);
    },
    onError: (err: unknown) => {
      const body = (err as { body?: CommandResponse }).body;
      if (body?.status != null) {
        setAdvancedResult(body);
      } else {
        setAdvancedResult({
          status: 'error',
          stationId,
          action: advancedAction,
          error: getErrorMessage(err, t),
        });
      }
    },
  });

  function openQuickAction(action: QuickAction | QuickAction16): void {
    setActiveAction(action);
    setForm(is16 ? INITIAL_FORM_16 : INITIAL_FORM);
    setQuickErrorsShown(false);
    setResult(null);
    mutation.reset();
  }

  function closeQuickAction(): void {
    setActiveAction(null);
    setResult(null);
    mutation.reset();
  }

  function performQuickSubmit(): void {
    if (quick == null) return;
    setResult(null);
    mutation.mutate(quick);
  }

  function handleQuickSubmit(): void {
    if (activeAction == null) return;
    if (
      activeAction === 'UpdateFirmware' &&
      Object.keys(getFirmwareSignatureErrors(firmwareSigning(form), t)).length > 0
    ) {
      return;
    }
    if (Object.keys(quickErrors).length > 0) {
      setQuickErrorsShown(true);
      return;
    }
    if (DESTRUCTIVE_QUICK_ACTIONS.has(activeAction)) {
      setConfirmPending(true);
      return;
    }
    performQuickSubmit();
  }

  function translateIssues(errors: ValidationErrors): Record<string, string> {
    return Object.fromEntries(
      Object.entries(errors).map(([path, issue]) => {
        const key = issue.key as 'validation.required';
        return [path, t(key, issue.params ?? {})];
      }),
    );
  }

  function handleAdvancedSubmit(): void {
    let parsed: Record<string, unknown>;
    const usingRawInput = rawMode || schemaError;
    if (usingRawInput) {
      const value = tryParseJson(advancedPayload);
      if (value == null || typeof value !== 'object' || Array.isArray(value)) {
        setAdvancedOpen(true);
        setAdvancedResult({
          status: 'error',
          stationId,
          action: advancedAction,
          error: t('commands.invalidJson'),
        });
        return;
      }
      parsed = value as Record<string, unknown>;
    } else {
      parsed = formValuesToPayload(schemaFormValues, resolvedFields, timezone);
    }

    // Schema-derived validation: catch missing/invalid fields locally instead
    // of letting the OCPP validator on the API return a bare 400.
    if (!schemaError && resolvedFields.length > 0) {
      const errors = usingRawInput
        ? validatePayload(parsed, resolvedFields)
        : validateFormValues(schemaFormValues, resolvedFields, timezone);
      if (Object.keys(errors).length > 0) {
        setValidationErrors(errors);
        if (usingRawInput) {
          const summary = Object.entries(translateIssues(errors))
            .map(([path, message]) => `${path}: ${message}`)
            .join('\n');
          setAdvancedOpen(true);
          setAdvancedResult({
            status: 'error',
            stationId,
            action: advancedAction,
            error: `${t('commands.validationFailed')}\n${summary}`,
          });
        }
        return;
      }
    }

    setValidationErrors({});
    setAdvancedOpen(true);
    // Some payloads need a further permission (a certificate signing trigger, a Plug and
    // Charge DataTransfer): refuse them here as the API would.
    if (!canSend(advancedAction, parsed)) {
      setAdvancedResult({
        status: 'error',
        stationId,
        action: advancedAction,
        error: t('errors.INSUFFICIENT_PERMISSIONS'),
      });
      return;
    }
    setAdvancedResult(null);
    advancedMutation.mutate({ action: advancedAction, payload: parsed });
  }

  // Commands the user cannot send (the feature permission of the action)
  // are hidden, with a note that some are.
  const offered = (action: string): boolean => !isLocalController || action !== 'UpdateFirmware';
  const allQuickActions = (is16 ? QUICK_ACTIONS_16 : QUICK_ACTIONS).filter(({ action }) =>
    offered(action),
  );
  const allCsmsActions = (
    is16 ? CSMS_ACTIONS_16 : ocppProtocol === 'ocpp2.0.1' ? CSMS_ACTIONS_201 : CSMS_ACTIONS
  ).filter(offered);
  const quickActions = allQuickActions.filter(({ action }) => canSend(action));
  const csmsActions = allCsmsActions.filter((action) => canSend(action));
  const canSendAdvanced = csmsActions.length > 0;
  const someCommandsHidden =
    quickActions.length < allQuickActions.length || csmsActions.length < allCsmsActions.length;

  const activeLabelKey = allQuickActions.find(({ action }) => action === activeAction)?.labelKey;

  return (
    <TabPanel title={t('stations.ocppCommands')} bodyClassName="space-y-6">
      {someCommandsHidden && (
        <p className="text-sm text-muted-foreground">{t('commands.hiddenByPermission')}</p>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
        {quickActions.map(({ action, labelKey }) => (
          <Button
            key={action}
            variant="outline"
            size="wrap"
            onClick={() => {
              openQuickAction(action);
            }}
          >
            {t(labelKey)}
          </Button>
        ))}
      </div>

      {canSendAdvanced && (
        <div className="space-y-3">
          <SectionHeading title={t('commands.advancedCommand')} />
          <FormField id="advanced-action-select" label={t('commands.action')}>
            <Select
              id="advanced-action-select"
              value={advancedAction}
              onChange={(e) => {
                setAdvancedAction(e.target.value);
                setSchemaFormValues({});
                setValidationErrors({});
                setAdvancedPayload('{}');
                setRawMode(false);
                setAdvancedResult(null);
              }}
            >
              <option value="">{t('common.select')}</option>
              {csmsActions.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </FormField>
          {advancedAction !== '' && (
            <div className="space-y-3" data-date-fields>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="whitespace-nowrap">{t('commands.payloadJson')}</Label>
                  {!schemaLoading && !schemaError && (
                    <Button
                      type="button"
                      variant="link"
                      size="inline"
                      onClick={() => {
                        if (rawMode) {
                          syncJsonToForm();
                        } else {
                          syncFormToJson();
                        }
                        setValidationErrors({});
                        setRawMode((prev) => !prev);
                      }}
                    >
                      {rawMode ? t('commands.switchToForm') : t('commands.switchToJson')}
                    </Button>
                  )}
                </div>
                {schemaLoading ? (
                  <LoadingLogo size="inline" />
                ) : rawMode || schemaError ? (
                  <Textarea
                    value={advancedPayload}
                    onChange={(e) => {
                      setAdvancedPayload(e.target.value);
                    }}
                    className="font-mono"
                    rows={4}
                  />
                ) : (
                  <SchemaForm
                    fields={resolvedFields}
                    values={schemaFormValues}
                    errors={translateIssues(validationErrors)}
                    onChange={(values) => {
                      setSchemaFormValues(values);
                      // Re-validate live once errors are showing so fixed
                      // fields clear as the operator types.
                      if (Object.keys(validationErrors).length > 0) {
                        setValidationErrors(validateFormValues(values, resolvedFields, timezone));
                      }
                    }}
                  />
                )}
              </div>
              <Button
                size="sm"
                onClick={(e) => {
                  if (stoppedByUnreadableDate(e.currentTarget)) return;
                  advancedMutation.reset();
                  handleAdvancedSubmit();
                }}
                disabled={advancedMutation.isPending}
                className="relative"
              >
                <ButtonPendingLabel pending={advancedMutation.isPending}>
                  {t('common.send')}
                </ButtonPendingLabel>
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog
        open={activeAction != null}
        onOpenChange={(open) => {
          if (!open) closeQuickAction();
        }}
      >
        <DialogContent data-date-fields>
          <DialogHeader>
            <DialogTitle>
              {activeLabelKey != null && t(activeLabelKey)}{' '}
              <OcppActionName name={quick?.action ?? ''} />
            </DialogTitle>
          </DialogHeader>
          <div className="min-w-0" data-testid="quick-command-body">
            {activeAction != null &&
              (is16 ? (
                <QuickActionForm16
                  action={activeAction as QuickAction16}
                  form={form}
                  onChange={(patch) => {
                    setForm((prev) => ({ ...prev, ...patch }));
                  }}
                  field={quickField}
                  internalStationId={internalStationId}
                />
              ) : (
                <QuickActionForm
                  action={activeAction as QuickAction}
                  form={form}
                  onChange={(patch) => {
                    setForm((prev) => ({ ...prev, ...patch }));
                  }}
                  field={quickField}
                  internalStationId={internalStationId}
                />
              ))}
            {result != null && (
              <div className="mt-4">
                <CommandResult result={result} data-testid="quick-command-response" />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeQuickAction}>
              {t('common.close')}
            </Button>
            {/* Once the station answered, or the command was queued or failed, only
                Close: a Send here would send the command again. */}
            {result == null && (
              <Button
                onClick={(e) => {
                  if (!stoppedByUnreadableDate(e.currentTarget)) handleQuickSubmit();
                }}
                disabled={mutation.isPending || quickSchema.isLoading}
                className="relative"
              >
                <ButtonPendingLabel pending={mutation.isPending}>
                  {t('common.send')}
                </ButtonPendingLabel>
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmPending}
        onOpenChange={setConfirmPending}
        title={
          activeAction != null
            ? t('commands.confirmTitle', {
                action: activeLabelKey != null ? t(activeLabelKey) : '',
              })
            : t('common.confirm')
        }
        description={
          activeAction != null
            ? activeAction === 'Reset' && form.resetType === 'OnIdle'
              ? t('commands.confirmWhenIdle', { stationId })
              : t('commands.confirmDescription', {
                  action: activeLabelKey != null ? t(activeLabelKey) : '',
                  stationId,
                })
            : ''
        }
        confirmLabel={t('common.send')}
        variant="destructive"
        onConfirm={() => {
          performQuickSubmit();
        }}
      />

      <Dialog open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{advancedAction}</DialogTitle>
          </DialogHeader>
          <div className="min-w-0" data-testid="advanced-command-body">
            {advancedMutation.isPending && (
              <ProgressLine>{t('commands.waitingForResponse')}</ProgressLine>
            )}
            {advancedResult != null && (
              <CommandResult result={advancedResult} data-testid="advanced-command-response" />
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setAdvancedOpen(false);
              }}
            >
              {t('common.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </TabPanel>
  );
}
