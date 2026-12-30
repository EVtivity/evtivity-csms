// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { optionalEmailError } from '@/lib/field-checks';
import { useMemo, useState } from 'react';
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
import { normalizeChargerPlateColor, resolveBrandColor } from '@evtivity/lib/charger-plate-colors';
import { toIso3166Alpha2 } from '@evtivity/load-rules/country';
import { isUiLanguage } from '@evtivity/lib/languages';
import { normalizePortalUrl } from '@evtivity/lib/portal-url';
import { DEFAULT_WEEK_START, isWeekStart, type WeekStart } from '@evtivity/lib/report-period';
import { SaveButton } from '@/components/save-button';
import { CountrySelect } from '@/components/ui/country-select';
import { DistanceUnitSelect } from '@/components/ui/distance-unit-select';
import { LanguageSelect } from '@/components/ui/language-select';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { getErrorMessage } from '@/lib/error-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
import { SavedMessage } from '@/components/saved-message';
import { ChargerPlateColorFields, chargerPlateColorErrors } from './ChargerPlateColorFields';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { CompanyPictureField } from './CompanyPictureField';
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

/** The settings a save of the form writes, the portal URL first. */
function companySettingEntries(vals: CompanyValues): SettingEntries {
  return {
    'company.portalUrl': vals.portalUrl,
    'company.name': vals.name,
    'company.currency': vals.currency,
    'company.priceDisplay': vals.priceDisplay,
    'company.taxBasis': vals.taxBasis,
    'system.timezone': vals.timezone,
    'company.weekStart': vals.weekStart,
    'system.driverLanguage': vals.driverLanguage,
    'system.distanceUnit': vals.driverDistanceUnit,
    'company.contactEmail': vals.contactEmail,
    'company.supportEmail': vals.supportEmail,
    'company.supportPhone': vals.supportPhone,
    'company.street': vals.street,
    'company.city': vals.city,
    'company.state': vals.state,
    'company.zip': vals.zip,
    'company.country': vals.country,
    'company.themeColor': vals.themeColor.trim(),
    'company.chargerColorAc': vals.chargerColorAc.trim(),
    'company.chargerColorDc': vals.chargerColorDc.trim(),
    'company.metaDescription': vals.metaDescription,
    'company.metaKeywords': vals.metaKeywords,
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

  const savedCurrency =
    typeof settings?.['company.currency'] === 'string'
      ? settings['company.currency'].trim().toUpperCase()
      : '';
  const savedCurrencyUnsupported = savedCurrency !== '' && !isSupportedCurrency(savedCurrency);

  const loadedCompany = useMemo(() => companyValuesFrom(settings), [settings]);
  const [companyValues, setCompanyValues, takeNextCompanyLoad, companyBase] =
    useLoadedValues<CompanyValues>(loadedCompany);
  const saveSettings = useSettingsSave(companyBase);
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
  const [question, setQuestion] = useState<'currency' | 'taxBasis' | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const savedTaxBasis = resolveTaxBasis(settings?.['company.taxBasis']);
  const contactEmailError = optionalEmailError(t, companyContactEmail);
  const supportEmailError = optionalEmailError(t, companySupportEmail);
  // A color an earlier version stored in another form stays until it is changed, so it never
  // blocks a save of the other fields.
  const themeColorError =
    companyThemeColor !== companyBase.themeColor &&
    normalizeChargerPlateColor(companyThemeColor) == null
      ? t('validation.hexColor')
      : undefined;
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
    // The portal URL comes first: a refused proof saves nothing else.
    mutationFn: (vals: CompanyValues) =>
      saveSettings(
        companySettingEntries(vals),
        companySettingEntries(companyBase),
        portalNeedsProof && portalProof != null
          ? { 'company.portalUrl': { proof: portalProof } }
          : {},
      ),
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

  const picture = (key: string): string => {
    const stored = settings?.[key];
    return typeof stored === 'string' ? stored : '';
  };
  const onPictureSaved = (): void => {
    void invalidateSettings();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.companyInfo')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('settings.companyInfoDescription')}</p>
        <fieldset disabled={!canWriteSystem} className="space-y-4">
          <div className="grid gap-6 sm:grid-cols-2 items-start">
            <CompanyPictureField
              settingKey="company.logo"
              id="company-logo"
              label={t('settings.companyLogo')}
              help={t('settings.companyLogoHelp')}
              uploadLabel={t('settings.uploadLogo')}
              canReset={picture('company.logo') !== ''}
              canWrite={canWriteSystem}
              onSaved={onPictureSaved}
            >
              <img
                src={picture('company.logo') || '/evtivity-logo-animated.svg'}
                alt={t('settings.companyLogo')}
                className="h-16 w-16 rounded-sm border object-contain"
              />
            </CompanyPictureField>

            <CompanyPictureField
              settingKey="company.qrCodeIcon"
              id="company-qr-icon"
              label={t('settings.qrCodeIcon')}
              help={t('settings.qrCodeIconDescription')}
              uploadLabel={t('settings.uploadSvg')}
              format="svg"
              canReset
              // An empty icon prints none, so the default is the drawing itself.
              defaultValue={async () => (await fetch('/evtivity-logo.svg')).text()}
              canWrite={canWriteSystem}
              onSaved={onPictureSaved}
            >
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
            </CompanyPictureField>
          </div>

          <div className="grid gap-6 sm:grid-cols-2 items-start">
            <CompanyPictureField
              settingKey="company.favicon"
              id="company-favicon"
              label={t('settings.favicon')}
              help={t('settings.faviconDescription')}
              uploadLabel={t('settings.uploadFavicon')}
              canReset={picture('company.favicon') !== ''}
              canWrite={canWriteSystem}
              onSaved={onPictureSaved}
            >
              <img
                src={picture('company.favicon') || '/evtivity-logo.svg'}
                alt={t('settings.favicon')}
                className="h-8 w-8 rounded-sm border object-contain"
              />
            </CompanyPictureField>

            <CompanyPictureField
              settingKey="company.ogImage"
              id="company-og-image"
              label={t('settings.ogImage')}
              help={t('settings.ogImageDescription')}
              uploadLabel={t('settings.uploadOgImage')}
              canReset={picture('company.ogImage') !== ''}
              canWrite={canWriteSystem}
              onSaved={onPictureSaved}
            >
              {picture('company.ogImage') !== '' ? (
                <img
                  src={picture('company.ogImage')}
                  alt={t('settings.ogImage')}
                  className="h-16 w-28 rounded-sm border object-cover"
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t('settings.noOgImage')}</p>
              )}
            </CompanyPictureField>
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
            error={hasSubmitted ? themeColorError : undefined}
          >
            <div className="flex items-center gap-3">
              <input
                type="color"
                aria-label={t('settings.themeColorPicker')}
                value={resolveBrandColor(companyThemeColor)}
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
                invalid={hasSubmitted && themeColorError != null}
                aria-describedby={
                  hasSubmitted && themeColorError != null
                    ? 'company-theme-color-error company-theme-color-help'
                    : 'company-theme-color-help'
                }
                className="w-32"
                placeholder="#2563eb"
              />
            </div>
          </FormField>

          <ChargerPlateColorFields
            chargerColorAc={chargerColorAc}
            chargerColorDc={chargerColorDc}
            themeColor={companyThemeColor}
            showErrors={hasSubmitted}
            onChange={(key, value) => {
              companyField(key)(value);
            }}
          />

          <ConfirmDialog
            open={question === 'currency'}
            onOpenChange={(open) => {
              if (!open) setQuestion(null);
            }}
            title={t('settings.companyCurrencyConfirmTitle')}
            description={t('settings.companyCurrencyConfirmDescription', {
              from: loadedCompany.currency,
              to: companyCurrency,
            })}
            confirmLabel={t('settings.companyCurrencyConfirm')}
            variant="default"
            isPending={companyMutation.isPending}
            onConfirm={() => {
              if (companyTaxBasis !== savedTaxBasis) {
                setQuestion('taxBasis');
                return false;
              }
              setQuestion(null);
              saveCompany();
              return true;
            }}
          />
          <ConfirmDialog
            open={question === 'taxBasis'}
            onOpenChange={(open) => {
              if (!open) setQuestion(null);
            }}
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
              setQuestion(null);
              saveCompany();
            }}
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setHasSubmitted(true);
              if (Object.keys(chargerPlateColorErrors(companyValues)).length > 0) return;
              if (themeColorError != null) return;
              if (portalUrlError != null || contactEmailError != null || supportEmailError != null)
                return;
              if (portalNeedsProof && portalProof == null) {
                setPortalProofAsked(true);
                return;
              }
              // A different currency or tax basis reinterprets every stored tariff
              // price: confirm before saving it.
              if (companyCurrency !== loadedCompany.currency) {
                setQuestion('currency');
                return;
              }
              if (companyTaxBasis !== savedTaxBasis) {
                setQuestion('taxBasis');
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

              <FormField
                id="company-contact-email"
                label={t('settings.companyContactEmail')}
                error={hasSubmitted && contactEmailError}
              >
                <Input
                  id="company-contact-email"
                  type="email"
                  value={companyContactEmail}
                  onChange={(e) => {
                    setCompanyContactEmail(e.target.value);
                  }}
                />
              </FormField>

              <FormField
                id="company-support-email"
                label={t('settings.companySupportEmail')}
                error={hasSubmitted && supportEmailError}
              >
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
              error={hasSubmitted ? portalUrlError : undefined}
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
        </fieldset>
      </CardContent>
    </Card>
  );
}
