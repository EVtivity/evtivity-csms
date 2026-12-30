// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Textarea } from '@/components/ui/textarea';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { SaveButton } from '@/components/save-button';
import { ResetButton } from '@/components/reset-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { LANGUAGES, LanguageSelect } from '@/components/ui/language-select';
import { getErrorMessage } from '@/lib/error-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave } from '@/hooks/use-settings-save';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { SideList } from '@/components/ui/side-list';
import { VariableChip } from '@/components/ui/variable-chip';
import { FieldLock } from '@/components/ui/field-lock';
import { FormField } from '@/components/ui/form-field';
import {
  NumberSettingField,
  numberSettingText,
  numberSettingTextError,
} from './NumberSettingField';

type StationMessageState =
  | 'available'
  | 'occupied'
  | 'reserved'
  | 'charging'
  | 'suspended'
  | 'discharging'
  | 'faulted'
  | 'unavailable'
  | 'payment_failed'
  | 'payment_required'
  | 'guest_unauthorized'
  | 'unauthorized'
  | 'prepaid_exhausted'
  | 'account_credit_limit'
  | 'card_monthly_limit'
  | 'card_charge_scope'
  | 'usage_limit'
  | 'terminal_card'
  | 'terminal_result'
  | 'terminal_receipt';

type StationMessageLanguage = (typeof LANGUAGES)[number]['code'];

function isStationMessageLanguage(value: unknown): value is StationMessageLanguage {
  return LANGUAGES.some((lang) => lang.code === value);
}

interface TemplateRow {
  state: StationMessageState;
  language: StationMessageLanguage;
  body: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface ListResponse {
  data: TemplateRow[];
}

interface PreviewResponse {
  rendered: string;
}

interface VariableDef {
  name: string;
  descriptionKey: string;
  states: ReadonlySet<StationMessageState>;
}

const REFRESH_KEY = 'stationMessage.charging.refreshSeconds';
const EVENT_TTL_KEY = 'stationMessage.eventMessageTtlSeconds';

const ALL: ReadonlySet<StationMessageState> = new Set([
  'available',
  'occupied',
  'reserved',
  'charging',
  'suspended',
  'discharging',
  'faulted',
  'unavailable',
  'payment_failed',
  'payment_required',
  'guest_unauthorized',
  'unauthorized',
  'prepaid_exhausted',
  'account_credit_limit',
  'card_monthly_limit',
  'card_charge_scope',
  'usage_limit',
  'terminal_card',
  'terminal_result',
  'terminal_receipt',
]);

const VARIABLES: VariableDef[] = [
  { name: 'companyName', descriptionKey: 'messages.varCompanyName', states: ALL },
  { name: 'brandLine', descriptionKey: 'messages.varBrandLine', states: ALL },
  { name: 'stationOcppId', descriptionKey: 'messages.varStationOcppId', states: ALL },
  { name: 'supportPhone', descriptionKey: 'messages.varSupportPhone', states: ALL },
  {
    name: 'pricingDisplay',
    descriptionKey: 'messages.varPricingDisplay',
    states: new Set(['available']),
  },
  {
    name: 'energyPrice',
    descriptionKey: 'messages.varEnergyPrice',
    states: new Set(['available']),
  },
  { name: 'timePrice', descriptionKey: 'messages.varTimePrice', states: new Set(['available']) },
  { name: 'sessionFee', descriptionKey: 'messages.varSessionFee', states: new Set(['available']) },
  { name: 'idleFee', descriptionKey: 'messages.varIdleFee', states: new Set(['available']) },
  {
    name: 'taxRatePercent',
    descriptionKey: 'messages.varTaxRatePercent',
    states: new Set(['available', 'suspended']),
  },
  {
    name: 'pricesIncludeTax',
    descriptionKey: 'messages.varPricesIncludeTax',
    states: new Set(['available', 'suspended']),
  },
  {
    name: 'energyKwh',
    descriptionKey: 'messages.varEnergyKwh',
    states: new Set(['charging', 'suspended', 'discharging']),
  },
  {
    name: 'powerKw',
    descriptionKey: 'messages.varPowerKw',
    states: new Set(['charging', 'discharging']),
  },
  {
    name: 'costFormatted',
    descriptionKey: 'messages.varCostFormatted',
    states: new Set(['charging', 'suspended', 'discharging']),
  },
  {
    name: 'elapsedFormatted',
    descriptionKey: 'messages.varElapsedFormatted',
    states: new Set(['charging', 'suspended', 'discharging']),
  },
  {
    name: 'idleFeeRate',
    descriptionKey: 'messages.varIdleFeeRate',
    states: new Set(['suspended']),
  },
  {
    name: 'driverFirstName',
    descriptionKey: 'messages.varDriverFirstName',
    states: new Set(['charging', 'suspended', 'reserved']),
  },
  {
    name: 'reservationExpiresAt',
    descriptionKey: 'messages.varReservationExpiresAt',
    states: new Set(['reserved']),
  },
  {
    name: 'terminalAmount',
    descriptionKey: 'messages.varTerminalAmount',
    states: new Set(['terminal_card', 'terminal_receipt']),
  },
  {
    name: 'paymentApproved',
    descriptionKey: 'messages.varPaymentApproved',
    states: new Set(['terminal_result']),
  },
  {
    name: 'plugInAnyConnector',
    descriptionKey: 'messages.varPlugInAnyConnector',
    states: new Set(['terminal_result']),
  },
  {
    name: 'receiptUrl',
    descriptionKey: 'messages.varReceiptUrl',
    states: new Set(['terminal_receipt']),
  },
];

const STATES: StationMessageState[] = [
  'available',
  'occupied',
  'reserved',
  'charging',
  'suspended',
  'discharging',
  'faulted',
  'unavailable',
  // Event-driven one-shot messages. Not bound to a MessageState slot; pushed
  // by server-side flows (e.g. payment gate stopping a session) with TTL.
  'payment_failed',
  'payment_required',
  'guest_unauthorized',
  'unauthorized',
  'prepaid_exhausted',
  'account_credit_limit',
  'card_monthly_limit',
  'card_charge_scope',
  'usage_limit',
  // Payment terminal prompts, shown on the station display for a terminal
  // without a screen (VP7200): present card, result, receipt link.
  'terminal_card',
  'terminal_result',
  'terminal_receipt',
];

const STATE_LABEL_KEY: Record<StationMessageState, string> = {
  available: 'messages.stateAvailable',
  occupied: 'messages.stateOccupied',
  reserved: 'messages.stateReserved',
  charging: 'messages.stateCharging',
  suspended: 'messages.stateSuspended',
  discharging: 'messages.stateDischarging',
  faulted: 'messages.stateFaulted',
  unavailable: 'messages.stateUnavailable',
  payment_failed: 'messages.statePaymentFailed',
  payment_required: 'messages.statePaymentRequired',
  guest_unauthorized: 'messages.stateGuestUnauthorized',
  unauthorized: 'messages.stateUnauthorized',
  prepaid_exhausted: 'messages.statePrepaidExhausted',
  account_credit_limit: 'messages.stateAccountCreditLimit',
  card_monthly_limit: 'messages.stateCardMonthlyLimit',
  card_charge_scope: 'messages.stateCardChargeScope',
  usage_limit: 'messages.stateUsageLimit',
  terminal_card: 'messages.stateTerminalCard',
  terminal_result: 'messages.stateTerminalResult',
  terminal_receipt: 'messages.stateTerminalReceipt',
};

/** Translated name of a station message state, or the raw code for an unknown one. */
export function stationMessageStateLabel(t: TFunction, state: string): string {
  const key = (STATE_LABEL_KEY as Record<string, string | undefined>)[state];
  return key != null ? t(key as never) : state;
}

interface StationMessageValues {
  enabled: boolean;
  pricingFormat: string;
  refreshSeconds: string;
  eventMessageTtlSeconds: string;
  brandLine: string;
  language: StationMessageLanguage;
}

/** The station message form values as stored (defaults while the settings load). */
function stationMessageValuesFrom(
  settings: Record<string, unknown> | undefined,
): StationMessageValues {
  const fmt = settings?.['stationMessage.pricingFormat'];
  const brand = settings?.['stationMessage.brandLine'];
  const language = settings?.['stationMessage.language'];
  return {
    enabled: settings?.['stationMessage.enabled'] === true,
    pricingFormat: typeof fmt === 'string' ? fmt : 'compact',
    refreshSeconds: numberSettingText(settings, REFRESH_KEY),
    eventMessageTtlSeconds: numberSettingText(settings, EVENT_TTL_KEY),
    brandLine: typeof brand === 'string' ? brand : '',
    language: isStationMessageLanguage(language) ? language : 'en',
  };
}

interface StationMessageSettingsProps {
  settings: Record<string, unknown> | undefined;
}

export function StationMessageSettings({
  settings,
}: StationMessageSettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Template writes are company-wide: the API answers 404 to a site-restricted user.
  const canWriteTemplates = useHasCompanyWidePermission('settings.integrations:write');
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');

  // Settings keys
  const loaded = useMemo(() => stationMessageValuesFrom(settings), [settings]);
  const [form, setForm, takeNextLoad, base] = useLoadedValues<StationMessageValues>(loaded);
  const [numbersSubmitted, setNumbersSubmitted] = useState(false);
  const saveSettings = useSettingsSave(base);
  const { enabled, pricingFormat, refreshSeconds, eventMessageTtlSeconds, brandLine } = form;
  const displayLanguage = form.language;
  const setField =
    <K extends keyof StationMessageValues>(key: K) =>
    (value: StationMessageValues[K]): void => {
      setForm((prev) => ({ ...prev, [key]: value }));
    };
  const setEnabled = setField('enabled');
  const setPricingFormat = setField('pricingFormat');
  const setRefreshSeconds = setField('refreshSeconds');
  const setEventMessageTtlSeconds = setField('eventMessageTtlSeconds');
  const setBrandLine = setField('brandLine');
  const setDisplayLanguage = setField('language');
  // Language of the template being edited. Follows the display language until
  // the operator picks another one.
  const [editLanguage, setEditLanguage] = useState<StationMessageLanguage | null>(null);

  const templateLanguage = editLanguage ?? displayLanguage;

  // Templates list
  const { data: templates } = useQuery({
    queryKey: ['station-message-templates'],
    queryFn: () => api.get<ListResponse>('/v1/station-message-templates'),
  });

  const [selectedState, setSelectedState] = useState<StationMessageState>('available');
  const [bodyDraft, setBodyDraft] = useState('');
  const [originalBody, setOriginalBody] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const templatesByState = useMemo(() => {
    const map = new Map<StationMessageState, TemplateRow>();
    if (templates != null) {
      for (const row of templates.data) {
        if (row.language === templateLanguage) map.set(row.state, row);
      }
    }
    return map;
  }, [templates, templateLanguage]);

  // The draft follows the stored template when the state or language changes,
  // and on a templates reload only while it holds no unsaved edit (or still
  // holds what this card just saved or reset).
  const draftSource = useRef<{ key: string | null; original: string; taken: string | null }>({
    key: null,
    original: '',
    taken: null,
  });
  useEffect(() => {
    const row = templatesByState.get(selectedState);
    const body = row?.body ?? '';
    const key = `${selectedState}:${templateLanguage}`;
    const previous = draftSource.current;
    draftSource.current = { key, original: body, taken: null };
    setOriginalBody(body);
    setBodyDraft((draft) =>
      previous.key !== key || draft === previous.original || draft === previous.taken
        ? body
        : draft,
    );
  }, [selectedState, templateLanguage, templatesByState]);
  const takeNextTemplateLoad = (draft: string): void => {
    draftSource.current = { ...draftSource.current, taken: draft };
  };

  // Settings mutation
  const settingsMutation = useMutation({
    mutationFn: (vals: {
      enabled: boolean;
      pricingFormat: string;
      refreshSeconds: number;
      eventMessageTtlSeconds: number;
      brandLine: string;
      language: StationMessageLanguage;
    }) =>
      saveSettings(
        {
          'stationMessage.enabled': vals.enabled,
          'stationMessage.pricingFormat': vals.pricingFormat,
          'stationMessage.charging.refreshSeconds': vals.refreshSeconds,
          'stationMessage.eventMessageTtlSeconds': vals.eventMessageTtlSeconds,
          'stationMessage.brandLine': vals.brandLine,
          'stationMessage.language': vals.language,
        },
        {
          'stationMessage.enabled': base.enabled,
          'stationMessage.pricingFormat': base.pricingFormat,
          'stationMessage.charging.refreshSeconds': Number(base.refreshSeconds),
          'stationMessage.eventMessageTtlSeconds': Number(base.eventMessageTtlSeconds),
          'stationMessage.brandLine': base.brandLine,
          'stationMessage.language': base.language,
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast({ title: t('messages.settingsSaved'), variant: 'success' });
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  // Template save
  const saveMutation = useMutation({
    mutationFn: (vals: {
      state: StationMessageState;
      language: StationMessageLanguage;
      body: string;
    }) =>
      api.put<TemplateRow>(
        `/v1/station-message-templates/${vals.state}?language=${encodeURIComponent(vals.language)}`,
        { body: vals.body },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['station-message-templates'] });
      // Template changes are listed in the Settings History tab.
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
      toast({ title: t('messages.saved'), variant: 'success' });
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t, 'messages.saveFailed'), variant: 'destructive' });
    },
  });

  // Reset to default
  const resetMutation = useMutation({
    mutationFn: (vals: { state: StationMessageState; language: StationMessageLanguage }) =>
      api.delete<TemplateRow>(
        `/v1/station-message-templates/${vals.state}?language=${encodeURIComponent(vals.language)}`,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['station-message-templates'] });
      // Template changes are listed in the Settings History tab.
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
      toast({ title: t('messages.resetSuccess'), variant: 'success' });
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t, 'messages.saveFailed'), variant: 'destructive' });
    },
  });

  // Preview (debounced)
  const [preview, setPreview] = useState('');
  useEffect(() => {
    // The API rejects an empty body; before the templates load there is nothing to render.
    if (bodyDraft.trim() === '') {
      setPreview('');
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const result = await api.post<PreviewResponse>('/v1/station-message-templates/preview', {
            state: selectedState,
            language: templateLanguage,
            body: bodyDraft,
          });
          setPreview(result.rendered);
        } catch (err) {
          console.warn('Render station message preview failed', err);
          setPreview('');
        }
      })();
    }, 300);
    return () => {
      clearTimeout(timer);
    };
    // The API draws the saved price format and brand line, so a save of them draws it again.
  }, [selectedState, bodyDraft, templateLanguage, loaded.pricingFormat, loaded.brandLine]);

  const visibleVariables = useMemo(
    () => VARIABLES.filter((v) => v.states.has(selectedState)),
    [selectedState],
  );

  function insertVariableAtCursor(name: string): void {
    const token = `{{${name}}}`;
    const ta = textareaRef.current;
    if (ta == null) {
      setBodyDraft((prev) => prev + token);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const next = bodyDraft.slice(0, start) + token + bodyDraft.slice(end);
    setBodyDraft(next);
    requestAnimationFrame(() => {
      ta.selectionStart = start + token.length;
      ta.selectionEnd = start + token.length;
      ta.focus();
    });
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('messages.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('messages.description')}</p>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              setNumbersSubmitted(true);
              if (
                numberSettingTextError(REFRESH_KEY, refreshSeconds, t) != null ||
                numberSettingTextError(EVENT_TTL_KEY, eventMessageTtlSeconds, t) != null
              ) {
                settingsMutation.reset();
                return;
              }
              const sent = form;
              settingsMutation.mutate(
                {
                  enabled,
                  pricingFormat,
                  refreshSeconds: Number(refreshSeconds),
                  eventMessageTtlSeconds: Number(eventMessageTtlSeconds),
                  brandLine,
                  language: displayLanguage,
                },
                {
                  onSuccess: () => {
                    takeNextLoad(sent);
                  },
                },
              );
            }}
            noValidate
          >
            <SettingToggleRow
              label={t('messages.enabled')}
              description={t('messages.enabledDesc')}
              id="station-message-enabled"
              checked={enabled}
              onCheckedChange={(v) => {
                setEnabled(v);
              }}
            />

            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField
                id="station-message-pricing-format"
                label={t('messages.pricingFormat')}
                help={t('messages.pricingFormatDesc')}
              >
                <Select
                  id="station-message-pricing-format"
                  value={pricingFormat}
                  onChange={(e) => {
                    setPricingFormat(e.target.value);
                  }}
                >
                  <option value="compact">{t('settings.displayFormatCompact')}</option>
                  <option value="standard">{t('settings.displayFormatStandard')}</option>
                </Select>
              </FormField>

              <NumberSettingField
                settingKey={REFRESH_KEY}
                id="station-message-refresh-seconds"
                label={t('messages.refreshSeconds')}
                help={t('messages.refreshSecondsDesc')}
                value={refreshSeconds}
                onChange={setRefreshSeconds}
                submitted={numbersSubmitted}
              />

              <NumberSettingField
                settingKey={EVENT_TTL_KEY}
                id="station-message-event-ttl-seconds"
                label={t('messages.eventMessageTtlSeconds')}
                help={t('messages.eventMessageTtlSecondsDesc')}
                value={eventMessageTtlSeconds}
                onChange={setEventMessageTtlSeconds}
                submitted={numbersSubmitted}
              />
            </div>

            <FormField
              id="station-message-display-language"
              label={t('messages.displayLanguage')}
              help={t('messages.displayLanguageDesc')}
            >
              <LanguageSelect
                id="station-message-display-language"
                value={displayLanguage}
                onChange={(value) => {
                  if (isStationMessageLanguage(value)) setDisplayLanguage(value);
                }}
              />
            </FormField>

            <FormField
              id="station-message-brand-line"
              label={t('messages.brandLine')}
              help={t('messages.brandLineDesc')}
            >
              <Input
                id="station-message-brand-line"
                value={brandLine}
                onChange={(e) => {
                  setBrandLine(e.target.value);
                }}
              />
            </FormField>

            <SaveButton access={canWriteSystem} isPending={settingsMutation.isPending} />
          </form>
        </CardContent>
      </Card>

      <FieldLock locked={!canWriteTemplates}>
        <Card>
          <CardContent className="p-0">
            <div className="grid grid-cols-1 md:grid-cols-[220px_1fr]">
              <div className="border-b p-2 md:border-b-0 md:border-r">
                <SideList
                  aria-label={t('messages.title')}
                  value={selectedState}
                  onChange={(state) => {
                    setSelectedState(state as StationMessageState);
                  }}
                  items={STATES.map((state) => ({
                    value: state,
                    label: t(STATE_LABEL_KEY[state] as never),
                  }))}
                />
              </div>
              <div className="space-y-4 p-6">
                <Alert variant="info">
                  <Info className="h-4 w-4" />
                  <AlertDescription>{t('messages.description')}</AlertDescription>
                </Alert>

                {/* Chooses which text is shown. */}
                <FieldLock locked={false}>
                  <FormField
                    id="station-message-template-language"
                    label={t('messages.templateLanguage')}
                    help={t('messages.templateLanguageDesc')}
                  >
                    <LanguageSelect
                      id="station-message-template-language"
                      value={templateLanguage}
                      onChange={(value) => {
                        if (isStationMessageLanguage(value)) setEditLanguage(value);
                      }}
                      className="sm:w-60"
                    />
                  </FormField>
                </FieldLock>

                <FormField id="station-message-body" label={t('messages.bodyLabel')}>
                  <Textarea
                    id="station-message-body"
                    ref={textareaRef}
                    value={bodyDraft}
                    onChange={(e) => {
                      setBodyDraft(e.target.value);
                    }}
                    placeholder={t('messages.bodyPlaceholder')}
                    className="min-h-[160px] font-mono"
                  />
                </FormField>

                <FormField
                  id="station-message-variables"
                  label={t('messages.variablesLabel')}
                  as="group"
                  labelClassName="text-xs text-muted-foreground"
                  help={t('messages.variableHint')}
                >
                  <div className="flex flex-wrap gap-2">
                    {visibleVariables.map((v) => (
                      <VariableChip
                        key={v.name}
                        name={v.name}
                        description={t(v.descriptionKey as never)}
                        onInsert={insertVariableAtCursor}
                      />
                    ))}
                  </div>
                </FormField>

                <FormField
                  id="station-message-preview"
                  label={t('messages.preview')}
                  as="group"
                  labelClassName="text-xs text-muted-foreground"
                  help={t('messages.previewHint')}
                >
                  <pre className="min-h-24 whitespace-pre-wrap wrap-break-word rounded-md border bg-muted/30 px-3 py-2 font-mono text-sm">
                    {preview}
                  </pre>
                </FormField>

                {canWriteTemplates && (
                  <div className="flex justify-end flex-wrap items-center gap-3">
                    <SaveButton
                      access={canWriteTemplates}
                      isPending={saveMutation.isPending}
                      type="button"
                      disabled={bodyDraft === originalBody}
                      onClick={() => {
                        const sent = bodyDraft;
                        saveMutation.mutate(
                          { state: selectedState, language: templateLanguage, body: sent },
                          {
                            onSuccess: () => {
                              takeNextTemplateLoad(sent);
                            },
                          },
                        );
                      }}
                    />
                    <ResetButton
                      access={canWriteTemplates}
                      label={t('messages.resetToDefault')}
                      onClick={() => {
                        setResetOpen(true);
                      }}
                      disabled={resetMutation.isPending}
                    />
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </FieldLock>

      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title={t('messages.resetToDefault')}
        description={t('messages.confirmReset')}
        confirmLabel={t('messages.resetToDefault')}
        variant="destructive"
        isPending={resetMutation.isPending}
        onConfirm={() => {
          const draft = bodyDraft;
          resetMutation.mutate(
            { state: selectedState, language: templateLanguage },
            {
              onSuccess: () => {
                takeNextTemplateLoad(draft);
              },
            },
          );
        }}
      />
    </div>
  );
}
