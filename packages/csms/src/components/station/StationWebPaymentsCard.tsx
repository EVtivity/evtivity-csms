// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import { QR_CODE_QUALITIES, type QrCodeQuality } from '@evtivity/lib/web-payment-settings';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FormField } from '@/components/ui/form-field';
import { IdText } from '@/components/ui/id-text';

export type WebPaymentSupportStatus = 'supported' | 'not_supported' | 'unknown';

const SUPPORT_BADGE = {
  supported: { variant: 'success', label: 'stations.dynamicQrSupported' },
  not_supported: { variant: 'destructive', label: 'stations.dynamicQrNotSupported' },
  unknown: { variant: 'outline', label: 'stations.dynamicQrSupportUnknown' },
} as const satisfies Record<WebPaymentSupportStatus, { variant: string; label: string }>;

const SUPPORT_REASON = {
  reported: 'stations.dynamicQrReasonReported',
  not_available: 'stations.dynamicQrReasonNotAvailable',
  unknown_component: 'stations.dynamicQrReasonUnknownComponent',
  unknown_variable: 'stations.dynamicQrReasonUnknownVariable',
  ocpp_version: 'stations.dynamicQrOcpp21Only',
  offline: 'stations.dynamicQrReasonOffline',
  timeout: 'stations.dynamicQrReasonTimeout',
  command_failed: 'stations.dynamicQrReasonCommandFailed',
  unexpected_response: 'stations.dynamicQrReasonUnexpected',
  not_checked: 'stations.dynamicQrReasonNotChecked',
} as const;

export type WebPaymentSupportReason = keyof typeof SUPPORT_REASON;

export interface WebPaymentSupport {
  status: WebPaymentSupportStatus;
  reason: WebPaymentSupportReason;
  source: 'station' | 'device_model' | 'none';
  stationEnabled: boolean | null;
  checkedAt: string | null;
  /** WebPaymentsCtrlr.URLParameters the station fills in; null when not reported. */
  urlParameters: string[] | null;
  /** Whether the station has WebPaymentsCtrlr.QRCodeQuality; null when not known. */
  qrCodeQualityAvailable: boolean | null;
}

export interface WebPaymentConfig {
  enabled: boolean;
  validitySeconds: number | null;
  totpLength: number | null;
  totpVersion: string | null;
  urlTemplate: string | null;
  /** The station may hold another secret than the CSMS; absent from an older API. */
  unconfirmed?: boolean;
  /** The URLTemplate Enable or Rotate would send now (the resolved portal URL). */
  currentUrlTemplate: string;
  /** The portal URL is localhost or a loopback address phones cannot open. */
  portalUrlLoopback: boolean;
  /** WebPaymentsCtrlr.QRCodeQuality the station accepted, null when none. */
  qrCodeQuality: string | null;
  /** The company defaults of Settings > Payment > Dynamic QR Codes; absent from an older API. */
  defaults?: { validitySeconds: number; totpLength: number; qrCodeQuality: QrCodeQuality | null };
  /** Only on an Enable or Rotate answer: what the station did with QRCodeQuality. */
  qrCodeQualityStatus?: 'accepted' | 'not_sent' | 'not_supported' | 'rejected';
}

interface EnableBody {
  validitySeconds: number;
  totpLength: number;
  qrCodeQuality: QrCodeQuality | null;
}

function isQrCodeQuality(value: string): value is QrCodeQuality {
  return (QR_CODE_QUALITIES as readonly string[]).includes(value);
}

export interface StationWebPaymentsCardProps {
  stationId: string;
  ocppProtocol: string | null;
  isOnline: boolean;
}

function parseIntInRange(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

/**
 * The last check with the station beside the stored report. The answer to a check is stored too, a
 * moment later than the check, and a report never says that something is missing or that a check got
 * no answer. So a report replaces a check only when it is newer and says something else. What the
 * shown one leaves open stays known, whichever came first.
 */
export function mergeSupport(
  known: WebPaymentSupport | undefined,
  next: WebPaymentSupport,
): WebPaymentSupport {
  if (known == null) return next;
  const replaces =
    next.source === 'station' ||
    known.source !== 'station' ||
    (next.status !== 'unknown' &&
      next.status !== known.status &&
      (next.checkedAt ?? '') > (known.checkedAt ?? ''));
  const [shown, other] = replaces ? [next, known] : [known, next];
  return {
    ...shown,
    urlParameters: shown.urlParameters ?? other.urlParameters,
    qrCodeQualityAvailable: shown.qrCodeQualityAvailable ?? other.qrCodeQualityAvailable,
  };
}

/**
 * Dynamic QR codes (OCPP 2.1 C25): the CSMS sets WebPaymentsCtrlr on the
 * station and checks the one-time password in every scanned QR code.
 */
export function StationWebPaymentsCard({
  stationId,
  ocppProtocol,
  isOnline,
}: StationWebPaymentsCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');
  const timezone = useUserTimezone();
  // Unedited fields show the company defaults the configuration answer carries.
  const [validityEdit, setValidity] = useState<string | null>(null);
  const [lengthEdit, setLength] = useState<string | null>(null);
  const [qualityEdit, setQuality] = useState<string | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [qualityNotTaken, setQualityNotTaken] = useState(false);

  const queryKey = ['stations', stationId, 'web-payments'];
  const { data } = useQuery({
    queryKey,
    queryFn: () => api.get<WebPaymentConfig>(`/v1/stations/${stationId}/web-payments`),
  });

  const onError = (err: unknown): void => {
    // A change without a clear answer leaves the station unconfirmed.
    void queryClient.invalidateQueries({ queryKey, exact: true });
    toast({
      title: t('stations.dynamicQrFailed'),
      description: getErrorMessage(err, t),
      variant: 'destructive',
    });
  };
  const onSuccess = (config: WebPaymentConfig): void => {
    queryClient.setQueryData(queryKey, config);
    setHasSubmitted(false);
    setQualityNotTaken(
      config.qrCodeQualityStatus === 'not_supported' || config.qrCodeQualityStatus === 'rejected',
    );
  };

  const enableMutation = useMutation({
    mutationFn: (body: EnableBody) =>
      api.put<WebPaymentConfig>(`/v1/stations/${stationId}/web-payments`, body),
    onSuccess,
    onError,
  });
  const disableMutation = useMutation({
    mutationFn: () => api.delete<WebPaymentConfig>(`/v1/stations/${stationId}/web-payments`),
    onSuccess,
    onError,
  });

  const supported = isOcpp21(ocppProtocol);
  const supportKey = ['stations', stationId, 'web-payments', 'support'];
  const { data: support } = useQuery({
    queryKey: supportKey,
    queryFn: async () => {
      const stored = await api.get<WebPaymentSupport>(
        `/v1/stations/${stationId}/web-payments/support?live=false`,
      );
      return mergeSupport(queryClient.getQueryData<WebPaymentSupport>(supportKey), stored);
    },
    enabled: supported,
    staleTime: 60_000,
  });
  const checkMutation = useMutation({
    mutationFn: () =>
      api.get<WebPaymentSupport>(`/v1/stations/${stationId}/web-payments/support?live=true`),
    onSuccess: (result: WebPaymentSupport) => {
      queryClient.setQueryData<WebPaymentSupport>(supportKey, (known) =>
        mergeSupport(known, result),
      );
    },
    onError: (err: unknown) => {
      toast({
        title: t('stations.dynamicQrCheckFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const validity = validityEdit ?? String(data?.defaults?.validitySeconds ?? 60);
  const length = lengthEdit ?? String(data?.defaults?.totpLength ?? 8);
  const quality = qualityEdit ?? data?.defaults?.qrCodeQuality ?? '';
  // A station that answered UnknownVariable for QRCodeQuality gets none.
  const qualityUnavailable =
    support?.qrCodeQualityAvailable === false || data?.qrCodeQualityStatus === 'not_supported';
  const validitySeconds = parseIntInRange(validity, 6, 3600);
  const totpLength = parseIntInRange(length, 6, 32);
  const notSupported = support?.status === 'not_supported';
  const supportBadge = support != null ? SUPPORT_BADGE[support.status] : null;
  const templateOutdated =
    data?.enabled === true &&
    data.urlTemplate != null &&
    data.urlTemplate !== data.currentUrlTemplate;

  function handleEnable(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (validitySeconds == null || totpLength == null) return;
    const qrCodeQuality = !qualityUnavailable && isQrCodeQuality(quality) ? quality : null;
    enableMutation.mutate({ validitySeconds, totpLength, qrCodeQuality });
  }

  return (
    <Card>
      <CardHeader
        variant="actions"
        actionsPosition="inline"
        title={t('stations.dynamicQr')}
        actions={
          <Badge
            variant={
              data?.enabled !== true ? 'outline' : data.unconfirmed === true ? 'warning' : 'default'
            }
          >
            {data?.enabled === true ? t('stations.dynamicQrOn') : t('stations.dynamicQrOff')}
          </Badge>
        }
      />
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('stations.dynamicQrDescription')}</p>
        <p className="text-sm text-muted-foreground">{t('stations.dynamicQrRequirement')}</p>
        {!supported ? (
          <p className="text-sm text-muted-foreground">{t('stations.dynamicQrOcpp21Only')}</p>
        ) : (
          <>
            {data?.portalUrlLoopback === true && (
              <Alert variant="warning" data-testid="dynamic-qr-loopback">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{t('stations.dynamicQrPortalLoopback')}</AlertDescription>
              </Alert>
            )}
            {data?.enabled === true && data.unconfirmed === true && (
              <Alert variant="warning" data-testid="dynamic-qr-unconfirmed">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  {canWrite
                    ? t('stations.dynamicQrUnconfirmed', { rotate: t('stations.dynamicQrRotate') })
                    : t('stations.dynamicQrUnconfirmedReadOnly')}
                </AlertDescription>
              </Alert>
            )}
            {templateOutdated && (
              <Alert variant="info" data-testid="dynamic-qr-template-outdated">
                <Info className="h-4 w-4" />
                <AlertDescription>
                  {canWrite
                    ? t('stations.dynamicQrTemplateOutdated', { url: data.currentUrlTemplate })
                    : t('stations.dynamicQrTemplateOutdatedReadOnly')}
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3">
              <div className="space-y-1 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{t('stations.dynamicQrSupport')}</span>
                  {supportBadge != null && (
                    <Badge variant={supportBadge.variant}>{t(supportBadge.label)}</Badge>
                  )}
                </div>
                {support != null && (
                  <p className="text-muted-foreground">{t(SUPPORT_REASON[support.reason])}</p>
                )}
                {support != null && support.status !== 'not_supported' && (
                  <DescriptionList layout="inline" className="pt-1">
                    <DescriptionItem label={t('stations.dynamicQrUrlParameters')}>
                      {support.urlParameters == null
                        ? t('stations.dynamicQrNotReported')
                        : support.urlParameters.length === 0
                          ? t('stations.dynamicQrUrlParametersNone')
                          : support.urlParameters.join(', ')}
                    </DescriptionItem>
                    <DescriptionItem label={t('stations.dynamicQrQualitySupport')}>
                      {/* Asked or not, a station without the setting does not report it. */}
                      {support.qrCodeQualityAvailable === true
                        ? t('stations.dynamicQrQualityAvailable')
                        : t('stations.dynamicQrNotReported')}
                    </DescriptionItem>
                  </DescriptionList>
                )}
                {support?.checkedAt != null && (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      support.source === 'station'
                        ? 'stations.dynamicQrCheckedLive'
                        : 'stations.dynamicQrCheckedReport',
                      { time: formatDateTime(support.checkedAt, timezone) },
                    )}
                  </p>
                )}
              </div>
              {canWrite && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="relative"
                  disabled={!isOnline || checkMutation.isPending}
                  onClick={() => {
                    checkMutation.mutate();
                  }}
                >
                  <ButtonPendingLabel pending={checkMutation.isPending}>
                    {t('stations.dynamicQrCheckSupport')}
                  </ButtonPendingLabel>
                </Button>
              )}
            </div>
            {data?.enabled === true && (
              <DescriptionList layout="grid">
                <DescriptionItem label={t('stations.dynamicQrValidity')}>
                  {data.validitySeconds}
                </DescriptionItem>
                <DescriptionItem label={t('stations.dynamicQrLength')}>
                  {data.totpLength}
                </DescriptionItem>
                <DescriptionItem label={t('stations.dynamicQrQuality')}>
                  {data.qrCodeQuality ?? t('stations.dynamicQrQualityUnknown')}
                </DescriptionItem>
                <DescriptionItem
                  label={t('stations.dynamicQrUrlTemplate')}
                  span={2}
                  valueClassName="min-w-0 text-xs"
                >
                  {data.urlTemplate != null && <IdText value={data.urlTemplate} wrap />}
                </DescriptionItem>
              </DescriptionList>
            )}
            {qualityNotTaken && data?.enabled === true && (
              <Alert variant="info" data-testid="dynamic-qr-quality-not-taken">
                <Info className="h-4 w-4" />
                <AlertDescription>{t('stations.dynamicQrQualityNotTaken')}</AlertDescription>
              </Alert>
            )}
            {canWrite && (
              <form onSubmit={handleEnable} noValidate className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  {t('stations.dynamicQrDefaultsNote')}
                </p>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3 items-start">
                  <FormField
                    id="dynamic-qr-validity"
                    label={t('stations.dynamicQrValidity')}
                    error={
                      hasSubmitted && validitySeconds == null
                        ? t('stations.dynamicQrValidityRange')
                        : undefined
                    }
                  >
                    <Input
                      id="dynamic-qr-validity"
                      inputMode="numeric"
                      value={validity}
                      disabled={notSupported}
                      onChange={(e) => {
                        setValidity(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField
                    id="dynamic-qr-length"
                    label={t('stations.dynamicQrLength')}
                    error={
                      hasSubmitted && totpLength == null
                        ? t('stations.dynamicQrLengthRange')
                        : undefined
                    }
                  >
                    <Input
                      id="dynamic-qr-length"
                      inputMode="numeric"
                      value={length}
                      disabled={notSupported}
                      onChange={(e) => {
                        setLength(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField
                    id="dynamic-qr-quality"
                    label={t('stations.dynamicQrQuality')}
                    help={
                      qualityUnavailable
                        ? t('stations.dynamicQrQualityUnavailable')
                        : t('stations.dynamicQrQualityHelp')
                    }
                  >
                    <Select
                      id="dynamic-qr-quality"
                      value={qualityUnavailable ? '' : quality}
                      disabled={qualityUnavailable || notSupported}
                      onChange={(e) => {
                        setQuality(e.target.value);
                      }}
                    >
                      <option value="">{t('settings.webPayments.qualityStationDefault')}</option>
                      {QR_CODE_QUALITIES.map((q) => (
                        <option key={q} value={q}>
                          {t(`settings.webPayments.quality${q}`)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  {data?.enabled === true && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={disableMutation.isPending}
                      onClick={() => {
                        setDisableOpen(true);
                      }}
                    >
                      {t('stations.dynamicQrDisable')}
                    </Button>
                  )}
                  <Button
                    type="submit"
                    disabled={!isOnline || notSupported || enableMutation.isPending}
                  >
                    {data?.enabled === true
                      ? t('stations.dynamicQrRotate')
                      : t('stations.dynamicQrEnable')}
                  </Button>
                </div>
                {!isOnline && (
                  <p className="text-right text-sm text-muted-foreground">
                    {t('stations.dynamicQrOfflineHint')}
                  </p>
                )}
                {isOnline && notSupported && (
                  <p className="text-right text-sm text-muted-foreground">
                    {t('stations.dynamicQrNotSupportedHint')}
                  </p>
                )}
              </form>
            )}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title={t('stations.dynamicQrDisable')}
        description={t('stations.dynamicQrDisableConfirm')}
        confirmLabel={t('stations.dynamicQrDisable')}
        onConfirm={() => {
          disableMutation.mutate();
        }}
      />
    </Card>
  );
}
