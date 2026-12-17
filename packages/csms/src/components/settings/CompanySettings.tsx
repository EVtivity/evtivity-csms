// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import {
  DEFAULT_CURRENCY,
  SUPPORTED_CURRENCIES,
  isSupportedCurrency,
  type SupportedCurrency,
} from '@evtivity/lib/currency';
import {
  DEFAULT_PRICE_DISPLAY,
  DEFAULT_TAX_BASIS,
  isPriceDisplay,
  isTaxBasis,
  resolveTaxBasis,
  type PriceDisplay,
  type TaxBasis,
} from '@evtivity/lib/price-display';
import {
  DEFAULT_DISTANCE_UNIT,
  DEFAULT_DRIVER_LANGUAGE,
  isDistanceUnit,
  type DistanceUnit,
} from '@evtivity/lib/driver-defaults';
import { toIso3166Alpha2 } from '@evtivity/load-rules/country';
import { isUiLanguage } from '@evtivity/lib/languages';
import { normalizePortalUrl } from '@evtivity/lib/portal-url';
import { DEFAULT_WEEK_START, isWeekStart, type WeekStart } from '@evtivity/lib/report-period';
import { SaveButton } from '@/components/save-button';
import { CountrySelect } from '@/components/ui/country-select';
import { DistanceUnitSelect } from '@/components/ui/distance-unit-select';
import { LanguageSelect } from '@/components/ui/language-select';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { UploadButton } from '@/components/upload-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { SavedMessage } from '@/components/saved-message';
import { ChargerPlateColorFields, chargerPlateColorErrors } from './ChargerPlateColorFields';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { useMfaStatus } from '@/components/profile/mfa-status';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';

const CURRENCY_NAMES: Record<SupportedCurrency, string> = {
  USD: 'US Dollar',
  EUR: 'Euro',
  GBP: 'British Pound',
  CAD: 'Canadian Dollar',
  AUD: 'Australian Dollar',
  CHF: 'Swiss Franc',
  CNY: 'Chinese Yuan',
  INR: 'Indian Rupee',
  BRL: 'Brazilian Real',
  MXN: 'Mexican Peso',
  SEK: 'Swedish Krona',
  NOK: 'Norwegian Krone',
  DKK: 'Danish Krone',
  NZD: 'New Zealand Dollar',
  SGD: 'Singapore Dollar',
  HKD: 'Hong Kong Dollar',
  ZAR: 'South African Rand',
  ILS: 'Israeli Shekel',
  AED: 'UAE Dirham',
  SAR: 'Saudi Riyal',
  TWD: 'Taiwan Dollar',
  THB: 'Thai Baht',
  PLN: 'Polish Zloty',
  CZK: 'Czech Koruna',
  HUF: 'Hungarian Forint',
  TRY: 'Turkish Lira',
  COP: 'Colombian Peso',
  ARS: 'Argentine Peso',
  PHP: 'Philippine Peso',
  MYR: 'Malaysian Ringgit',
  IDR: 'Indonesian Rupiah',
};

interface CompanyValues {
  name: string;
  currency: string;
  priceDisplay: PriceDisplay;
  taxBasis: TaxBasis;
  timezone: string;
  weekStart: WeekStart;
  driverLanguage: string;
  driverDistanceUnit: DistanceUnit;
  contactEmail: string;
  supportEmail: string;
  supportPhone: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  portalUrl: string;
  themeColor: string;
  chargerColorAc: string;
  chargerColorDc: string;
  metaDescription: string;
  metaKeywords: string;
}

/** The company form values as stored (defaults while the settings load). */
function companyValuesFrom(settings: Record<string, unknown> | undefined): CompanyValues {
  const s = (key: string): string => {
    const v = settings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const priceDisplay = s('company.priceDisplay');
  const driverLanguage = s('system.driverLanguage');
  const driverDistanceUnit = s('system.distanceUnit');
  return {
    name: s('company.name') || 'EVtivity',
    currency: s('company.currency').trim().toUpperCase() || DEFAULT_CURRENCY,
    priceDisplay: isPriceDisplay(priceDisplay) ? priceDisplay : DEFAULT_PRICE_DISPLAY,
    taxBasis: settings == null ? DEFAULT_TAX_BASIS : resolveTaxBasis(settings['company.taxBasis']),
    timezone: s('system.timezone') || 'America/New_York',
    weekStart: isWeekStart(settings?.['company.weekStart'])
      ? settings['company.weekStart']
      : DEFAULT_WEEK_START,
    driverLanguage: isUiLanguage(driverLanguage) ? driverLanguage : DEFAULT_DRIVER_LANGUAGE,
    driverDistanceUnit: isDistanceUnit(driverDistanceUnit)
      ? driverDistanceUnit
      : DEFAULT_DISTANCE_UNIT,
    contactEmail: s('company.contactEmail'),
    supportEmail: s('company.supportEmail'),
    supportPhone: s('company.supportPhone'),
    street: s('company.street'),
    city: s('company.city'),
    state: s('company.state'),
    zip: s('company.zip'),
    // Older installs hold free text ("Germany"): the form edits its ISO code.
    country: toIso3166Alpha2(s('company.country')) ?? s('company.country'),
    portalUrl: s('company.portalUrl'),
    themeColor: s('company.themeColor') || '#2563eb',
    chargerColorAc: s('company.chargerColorAc'),
    chargerColorDc: s('company.chargerColorDc'),
    metaDescription: s('company.metaDescription'),
    metaKeywords: s('company.metaKeywords'),
  };
}

/** The origin of a portal URL, empty for an empty or unreadable one. */
function portalUrlOrigin(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return '';
  return URL.parse(trimmed)?.origin ?? '';
}

interface CompanySettingsProps {
  settings: Record<string, unknown> | undefined;
  svgDataUri: string | null;
  hasIcon: boolean;
}

export function CompanySettings({
  settings,
  svgDataUri,
  hasIcon,
}: CompanySettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  // Company settings also feed the public branding query (name, logo, currency).
  const invalidateSettings = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['settings'] }),
      queryClient.invalidateQueries({ queryKey: ['branding'] }),
      // The Create Driver form preselects the driver defaults.
      queryClient.invalidateQueries({ queryKey: ['drivers', 'defaults'] }),
    ]);
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const faviconInputRef = useRef<HTMLInputElement>(null);
  const ogImageInputRef = useRef<HTMLInputElement>(null);

  const savedCurrency =
    typeof settings?.['company.currency'] === 'string'
      ? settings['company.currency'].trim().toUpperCase()
      : '';
  const savedCurrencyUnsupported = savedCurrency !== '' && !isSupportedCurrency(savedCurrency);

  const loadedCompany = useMemo(() => companyValuesFrom(settings), [settings]);
  const [companyValues, setCompanyValues, takeNextCompanyLoad] =
    useLoadedValues<CompanyValues>(loadedCompany);
  const companyField =
    <K extends keyof CompanyValues>(key: K) =>
    (value: CompanyValues[K]): void => {
      setCompanyValues((prev) => ({ ...prev, [key]: value }));
    };
  const {
    name: companyName,
    currency: companyCurrency,
    priceDisplay: companyPriceDisplay,
    taxBasis: companyTaxBasis,
    timezone: companyTimezone,
    weekStart: companyWeekStart,
    driverLanguage,
    driverDistanceUnit,
    contactEmail: companyContactEmail,
    supportEmail: companySupportEmail,
    supportPhone: companySupportPhone,
    street: companyStreet,
    city: companyCity,
    state: companyState,
    zip: companyZip,
    country: companyCountry,
    portalUrl: companyPortalUrl,
    themeColor: companyThemeColor,
    chargerColorAc,
    chargerColorDc,
    metaDescription,
    metaKeywords,
  } = companyValues;
  const setCompanyName = companyField('name');
  const setCompanyCurrency = companyField('currency');
  const setCompanyPriceDisplay = companyField('priceDisplay');
  const setCompanyTaxBasis = companyField('taxBasis');
  const setCompanyTimezone = companyField('timezone');
  const setCompanyWeekStart = companyField('weekStart');
  const setDriverLanguage = companyField('driverLanguage');
  const setDriverDistanceUnit = companyField('driverDistanceUnit');
  const setCompanyContactEmail = companyField('contactEmail');
  const setCompanySupportEmail = companyField('supportEmail');
  const setCompanySupportPhone = companyField('supportPhone');
  const setCompanyStreet = companyField('street');
  const setCompanyCity = companyField('city');
  const setCompanyState = companyField('state');
  const setCompanyZip = companyField('zip');
  const setCompanyCountry = companyField('country');
  const setCompanyPortalUrl = companyField('portalUrl');
  const setCompanyThemeColor = companyField('themeColor');
  const setMetaDescription = companyField('metaDescription');
  const setMetaKeywords = companyField('metaKeywords');
  const [taxBasisConfirmOpen, setTaxBasisConfirmOpen] = useState(false);
  const [plateColorsSubmitted, setPlateColorsSubmitted] = useState(false);
  const savedTaxBasis = resolveTaxBasis(settings?.['company.taxBasis']);
  const portalUrlError =
    normalizePortalUrl(companyPortalUrl) == null
      ? t('settings.companyPortalUrlInvalid')
      : undefined;
  // The portal URL decides where driver links and station QR codes point: a
  // move to another origin needs a fresh proof from the session (release
  // review AZ-L1, the case 709 rule).
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [portalProof, setPortalProof] = useState<FactorProof | null>(null);
  const [portalProofFailure, setPortalProofFailure] = useState<ProofRejection | null>(null);
  const [portalProofAsked, setPortalProofAsked] = useState(false);
  const [portalProofRound, setPortalProofRound] = useState(0);
  const portalNeedsProof =
    proofKinds.length > 0 &&
    portalUrlOrigin(companyPortalUrl) !== portalUrlOrigin(loadedCompany.portalUrl);

  const companyMutation = useMutation({
    mutationFn: async (vals: CompanyValues) => {
      // The portal URL first: a refused proof saves nothing else.
      await api.put('/v1/settings/company.portalUrl', {
        value: vals.portalUrl,
        ...(portalNeedsProof && portalProof != null ? { proof: portalProof } : {}),
      });
      return Promise.all([
        api.put('/v1/settings/company.name', { value: vals.name }),
        api.put('/v1/settings/company.currency', { value: vals.currency }),
        api.put('/v1/settings/company.priceDisplay', { value: vals.priceDisplay }),
        api.put('/v1/settings/company.taxBasis', { value: vals.taxBasis }),
        api.put('/v1/settings/system.timezone', { value: vals.timezone }),
        api.put('/v1/settings/company.weekStart', { value: vals.weekStart }),
        api.put('/v1/settings/system.driverLanguage', { value: vals.driverLanguage }),
        api.put('/v1/settings/system.distanceUnit', { value: vals.driverDistanceUnit }),
        api.put('/v1/settings/company.contactEmail', { value: vals.contactEmail }),
        api.put('/v1/settings/company.supportEmail', { value: vals.supportEmail }),
        api.put('/v1/settings/company.supportPhone', { value: vals.supportPhone }),
        api.put('/v1/settings/company.street', { value: vals.street }),
        api.put('/v1/settings/company.city', { value: vals.city }),
        api.put('/v1/settings/company.state', { value: vals.state }),
        api.put('/v1/settings/company.zip', { value: vals.zip }),
        api.put('/v1/settings/company.country', { value: vals.country }),
        api.put('/v1/settings/company.themeColor', { value: vals.themeColor }),
        api.put('/v1/settings/company.chargerColorAc', { value: vals.chargerColorAc.trim() }),
        api.put('/v1/settings/company.chargerColorDc', { value: vals.chargerColorDc.trim() }),
        api.put('/v1/settings/company.metaDescription', { value: vals.metaDescription }),
        api.put('/v1/settings/company.metaKeywords', { value: vals.metaKeywords }),
      ]);
    },
    onSuccess: () => {
      void invalidateSettings();
    },
  });

  const saveCompany = (): void => {
    const sent = companyValues;
    companyMutation.mutate(sent, {
      onError: (err: unknown) => {
        setPortalProofFailure(proofRejection(err));
      },
      onSuccess: () => {
        takeNextCompanyLoad(sent);
        setPortalProof(null);
        setPortalProofAsked(false);
        setPortalProofFailure(null);
        setPortalProofRound((n) => n + 1);
      },
    });
  };

  const logoUploadMutation = useMutation({
    mutationFn: (dataUri: string) => api.put('/v1/settings/company.logo', { value: dataUri }),
    onSuccess: () => {
      void invalidateSettings();
    },
  });

  const faviconUploadMutation = useMutation({
    mutationFn: (dataUri: string) => api.put('/v1/settings/company.favicon', { value: dataUri }),
    onSuccess: () => {
      void invalidateSettings();
    },
  });

  const ogImageUploadMutation = useMutation({
    mutationFn: (dataUri: string) => api.put('/v1/settings/company.ogImage', { value: dataUri }),
    onSuccess: () => {
      void invalidateSettings();
    },
  });

  const uploadMutation = useMutation({
    mutationFn: (svg: string) => api.put('/v1/settings/company.qrCodeIcon', { value: svg }),
    onSuccess: () => {
      void invalidateSettings();
    },
  });

  function readImageAsDataUri(
    e: React.ChangeEvent<HTMLInputElement>,
    inputRef: React.RefObject<HTMLInputElement | null>,
    onResult: (dataUri: string) => void,
  ): void {
    const file = e.target.files?.[0];
    if (file == null) return;

    if (!file.type.startsWith('image/')) {
      toast({ title: t('settings.invalidImage'), variant: 'destructive' });
      return;
    }
    if (file.size > 512 * 1024) {
      toast({ title: t('settings.logoTooLarge'), variant: 'destructive' });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      onResult(reader.result as string);
    };
    reader.readAsDataURL(file);

    if (inputRef.current != null) inputRef.current.value = '';
  }

  function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>): void {
    readImageAsDataUri(e, logoInputRef, (uri) => {
      logoUploadMutation.mutate(uri);
    });
  }

  function handleFaviconChange(e: React.ChangeEvent<HTMLInputElement>): void {
    readImageAsDataUri(e, faviconInputRef, (uri) => {
      faviconUploadMutation.mutate(uri);
    });
  }

  function handleOgImageChange(e: React.ChangeEvent<HTMLInputElement>): void {
    readImageAsDataUri(e, ogImageInputRef, (uri) => {
      ogImageUploadMutation.mutate(uri);
    });
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0];
    if (file == null) return;

    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result as string;
      if (!text.trimStart().startsWith('<svg')) {
        toast({ title: t('settings.invalidSvg'), variant: 'destructive' });
        return;
      }
      uploadMutation.mutate(text);
    };
    reader.readAsText(file);

    if (fileInputRef.current != null) {
      fileInputRef.current.value = '';
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.companyInfo')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('settings.companyInfoDescription')}</p>

        <div className="grid gap-6 sm:grid-cols-2 items-start">
          <FormField
            id="company-logo"
            label={t('settings.companyLogo')}
            as="group"
            help={t('settings.uploadReplacesHint')}
          >
            <input
              ref={logoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleLogoChange}
            />
            <div className="flex items-center gap-4">
              {settings != null && typeof settings['company.logo'] === 'string' ? (
                <img
                  src={settings['company.logo']}
                  alt={t('settings.companyLogo')}
                  className="h-16 w-16 rounded-sm border object-contain"
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t('settings.noLogo')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <UploadButton
                  access={canWriteSystem}
                  label={t('settings.uploadLogo')}
                  onClick={() => {
                    logoInputRef.current?.click();
                  }}
                  disabled={logoUploadMutation.isPending}
                />
              </div>
            </div>
          </FormField>

          <FormField
            id="company-qr-icon"
            label={t('settings.qrCodeIcon')}
            as="group"
            help={`${t('settings.qrCodeIconDescription')} ${t('settings.uploadReplacesHint')}`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".svg"
              className="hidden"
              onChange={handleFileChange}
            />
            {hasIcon && svgDataUri != null ? (
              <div className="flex items-start gap-4">
                <div className="flex flex-col items-center gap-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t('settings.preview')}
                  </p>
                  <img
                    src={svgDataUri}
                    alt={t('settings.qrCodeIcon')}
                    className="h-16 w-16 rounded-sm border p-2"
                  />
                </div>
                <div className="flex flex-col items-center gap-1">
                  <p className="text-xs font-medium text-muted-foreground">QR</p>
                  <QRCodeSVG
                    value="https://portal.evtivity.com/charge/DEMO/1"
                    size={120}
                    level="H"
                    marginSize={4}
                    imageSettings={{
                      src: svgDataUri,
                      height: 24,
                      width: 24,
                      excavate: true,
                    }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('settings.noIcon')}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <UploadButton
                access={canWriteSystem}
                label={t('settings.uploadSvg')}
                onClick={() => {
                  fileInputRef.current?.click();
                }}
                disabled={uploadMutation.isPending}
              />
            </div>
          </FormField>
        </div>

        <div className="grid gap-6 sm:grid-cols-2 items-start">
          <FormField
            id="company-favicon"
            label={t('settings.favicon')}
            as="group"
            help={`${t('settings.faviconDescription')} ${t('settings.uploadReplacesHint')}`}
          >
            <input
              ref={faviconInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFaviconChange}
            />
            <div className="flex items-center gap-4">
              {settings != null &&
              typeof settings['company.favicon'] === 'string' &&
              settings['company.favicon'] !== '' ? (
                <img
                  src={settings['company.favicon']}
                  alt={t('settings.favicon')}
                  className="h-8 w-8 rounded-sm border object-contain"
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t('settings.noFavicon')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <UploadButton
                  access={canWriteSystem}
                  label={t('settings.uploadFavicon')}
                  onClick={() => {
                    faviconInputRef.current?.click();
                  }}
                  disabled={faviconUploadMutation.isPending}
                />
              </div>
            </div>
          </FormField>

          <FormField
            id="company-og-image"
            label={t('settings.ogImage')}
            as="group"
            help={`${t('settings.ogImageDescription')} ${t('settings.uploadReplacesHint')}`}
          >
            <input
              ref={ogImageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleOgImageChange}
            />
            <div className="flex items-center gap-4">
              {settings != null &&
              typeof settings['company.ogImage'] === 'string' &&
              settings['company.ogImage'] !== '' ? (
                <img
                  src={settings['company.ogImage']}
                  alt={t('settings.ogImage')}
                  className="h-16 w-28 rounded-sm border object-cover"
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t('settings.noOgImage')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <UploadButton
                  access={canWriteSystem}
                  label={t('settings.uploadOgImage')}
                  onClick={() => {
                    ogImageInputRef.current?.click();
                  }}
                  disabled={ogImageUploadMutation.isPending}
                />
              </div>
            </div>
          </FormField>
        </div>

        <div className="space-y-4">
          <h3 className="text-lg font-semibold">{t('settings.seoSettings')}</h3>
          <div className="grid gap-4 sm:grid-cols-2 items-start">
            <FormField
              id="meta-description"
              label={t('settings.metaDescription')}
              help={t('settings.metaDescriptionHelper')}
            >
              <Input
                id="meta-description"
                value={metaDescription}
                onChange={(e) => {
                  setMetaDescription(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="meta-keywords"
              label={t('settings.metaKeywords')}
              help={t('settings.metaKeywordsHelper')}
            >
              <Input
                id="meta-keywords"
                value={metaKeywords}
                onChange={(e) => {
                  setMetaKeywords(e.target.value);
                }}
              />
            </FormField>
          </div>
        </div>

        <FormField
          id="company-theme-color"
          label={t('settings.themeColor')}
          as="custom"
          help={t('settings.themeColorDescription')}
        >
          <div className="flex items-center gap-3">
            <input
              type="color"
              aria-label={t('settings.themeColorPicker')}
              value={companyThemeColor}
              onChange={(e) => {
                setCompanyThemeColor(e.target.value);
              }}
              className="h-9 w-9 cursor-pointer rounded-md border p-0.5"
            />
            <Input
              id="company-theme-color"
              value={companyThemeColor}
              onChange={(e) => {
                setCompanyThemeColor(e.target.value);
              }}
              className="w-32"
              placeholder="#2563eb"
            />
          </div>
        </FormField>

        <ChargerPlateColorFields
          chargerColorAc={chargerColorAc}
          chargerColorDc={chargerColorDc}
          themeColor={companyThemeColor}
          showErrors={plateColorsSubmitted}
          onChange={(key, value) => {
            companyField(key)(value);
          }}
        />

        <ConfirmDialog
          open={taxBasisConfirmOpen}
          onOpenChange={setTaxBasisConfirmOpen}
          title={t('settings.companyTaxBasisConfirmTitle')}
          description={t('settings.companyTaxBasisConfirmDescription', {
            basis:
              companyTaxBasis === 'gross'
                ? t('settings.companyTaxBasisGross')
                : t('settings.companyTaxBasisNet'),
          })}
          confirmLabel={t('settings.companyTaxBasisConfirm')}
          variant="default"
          isPending={companyMutation.isPending}
          onConfirm={() => {
            setTaxBasisConfirmOpen(false);
            saveCompany();
          }}
        />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPlateColorsSubmitted(true);
            if (Object.keys(chargerPlateColorErrors(companyValues)).length > 0) return;
            if (portalUrlError != null) return;
            if (portalNeedsProof && portalProof == null) {
              setPortalProofAsked(true);
              return;
            }
            // A different tax basis reinterprets every stored tariff price:
            // confirm before saving it.
            if (companyTaxBasis !== savedTaxBasis) {
              setTaxBasisConfirmOpen(true);
              return;
            }
            saveCompany();
          }}
          noValidate
          className="space-y-4"
        >
          <div className="grid gap-4 sm:grid-cols-2 items-start">
            <FormField id="company-name" label={t('settings.companyName')}>
              <Input
                id="company-name"
                value={companyName}
                onChange={(e) => {
                  setCompanyName(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="company-currency"
              label={t('settings.companyCurrency')}
              error={
                savedCurrencyUnsupported
                  ? t('settings.companyCurrencyUnsupported', { currency: savedCurrency })
                  : undefined
              }
            >
              <Select
                id="company-currency"
                value={companyCurrency}
                onChange={(e) => {
                  setCompanyCurrency(e.target.value);
                }}
              >
                {!isSupportedCurrency(companyCurrency) && (
                  <option value={companyCurrency} disabled>
                    {companyCurrency}
                  </option>
                )}
                {SUPPORTED_CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {`${code} - ${CURRENCY_NAMES[code]}`}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField
              id="company-price-display"
              label={t('settings.companyPriceDisplay')}
              help={t('settings.companyPriceDisplayHelper')}
            >
              <Select
                id="company-price-display"
                value={companyPriceDisplay}
                onChange={(e) => {
                  if (isPriceDisplay(e.target.value)) setCompanyPriceDisplay(e.target.value);
                }}
              >
                <option value="gross">{t('settings.companyPriceDisplayGross')}</option>
                <option value="net">{t('settings.companyPriceDisplayNet')}</option>
              </Select>
            </FormField>

            <FormField
              id="company-tax-basis"
              label={t('settings.companyTaxBasis')}
              help={t('settings.companyTaxBasisHelper')}
            >
              <Select
                id="company-tax-basis"
                value={companyTaxBasis}
                onChange={(e) => {
                  if (isTaxBasis(e.target.value)) setCompanyTaxBasis(e.target.value);
                }}
              >
                <option value="net">{t('settings.companyTaxBasisNet')}</option>
                <option value="gross">{t('settings.companyTaxBasisGross')}</option>
              </Select>
            </FormField>

            <FormField
              id="company-timezone"
              label={t('settings.companyTimezone')}
              help={t('settings.companyTimezoneHelper')}
            >
              <TimezoneSelect
                id="company-timezone"
                value={companyTimezone}
                onChange={setCompanyTimezone}
              />
            </FormField>

            <FormField
              id="company-week-start"
              label={t('settings.companyWeekStart')}
              help={t('settings.companyWeekStartHelper')}
            >
              <Select
                id="company-week-start"
                value={companyWeekStart}
                onChange={(e) => {
                  if (isWeekStart(e.target.value)) setCompanyWeekStart(e.target.value);
                }}
              >
                <option value="monday">{t('reports.days.monday')}</option>
                <option value="sunday">{t('reports.days.sunday')}</option>
              </Select>
            </FormField>

            <FormField
              id="company-driver-language"
              label={t('settings.driverLanguage')}
              help={t('settings.driverLanguageHelper')}
            >
              <LanguageSelect
                id="company-driver-language"
                value={driverLanguage}
                onChange={setDriverLanguage}
              />
            </FormField>

            <FormField
              id="company-driver-distance-unit"
              label={t('settings.driverDistanceUnit')}
              help={t('settings.driverDistanceUnitHelper')}
            >
              <DistanceUnitSelect
                id="company-driver-distance-unit"
                value={driverDistanceUnit}
                onChange={setDriverDistanceUnit}
              />
            </FormField>

            <FormField id="company-contact-email" label={t('settings.companyContactEmail')}>
              <Input
                id="company-contact-email"
                type="email"
                value={companyContactEmail}
                onChange={(e) => {
                  setCompanyContactEmail(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-support-email" label={t('settings.companySupportEmail')}>
              <Input
                id="company-support-email"
                type="email"
                value={companySupportEmail}
                onChange={(e) => {
                  setCompanySupportEmail(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-support-phone" label={t('settings.companySupportPhone')}>
              <Input
                id="company-support-phone"
                type="tel"
                value={companySupportPhone}
                onChange={(e) => {
                  setCompanySupportPhone(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-street" label={t('settings.companyStreet')}>
              <Input
                id="company-street"
                value={companyStreet}
                onChange={(e) => {
                  setCompanyStreet(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-city" label={t('settings.companyCity')}>
              <Input
                id="company-city"
                value={companyCity}
                onChange={(e) => {
                  setCompanyCity(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-state" label={t('settings.companyState')}>
              <Input
                id="company-state"
                value={companyState}
                onChange={(e) => {
                  setCompanyState(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-zip" label={t('settings.companyZip')}>
              <Input
                id="company-zip"
                value={companyZip}
                onChange={(e) => {
                  setCompanyZip(e.target.value);
                }}
              />
            </FormField>

            <FormField id="company-country" label={t('settings.companyCountry')}>
              <CountrySelect
                id="company-country"
                value={companyCountry}
                onChange={setCompanyCountry}
              />
            </FormField>
          </div>

          <FormField
            id="company-portal-url"
            label={t('settings.companyPortalUrl')}
            help={t('settings.companyPortalUrlHint')}
            error={plateColorsSubmitted ? portalUrlError : undefined}
          >
            <Input
              id="company-portal-url"
              type="url"
              placeholder="https://portal.example.com"
              value={companyPortalUrl}
              onChange={(e) => {
                setCompanyPortalUrl(e.target.value);
              }}
            />
          </FormField>
          {canWriteSystem && portalNeedsProof && (
            <FactorProofField
              key={`company-portal-url-${String(portalProofRound)}`}
              idPrefix="company-portal-url-proof"
              kinds={proofKinds}
              codeMethod={mfaStatus?.mfaMethod ?? null}
              description={t('settings.companyPortalUrlProofHint')}
              onChange={setPortalProof}
              rejection={portalProofFailure}
              showMissing={portalProofAsked}
            />
          )}

          <SaveButton access={canWriteSystem} isPending={companyMutation.isPending} />
          {companyMutation.isSuccess && <SavedMessage>{t('settings.companySaved')}</SavedMessage>}
          {companyMutation.isError && (
            <SaveError>
              {getErrorMessage(companyMutation.error, t, 'settings.companySaveFailed')}
            </SaveError>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
