// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { useMemo, useState } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { TabPanel } from '@/components/ui/tab-panel';
import { TabsContent } from '@/components/ui/tabs';
import { Select } from '@/components/ui/select';
import { LANGUAGES } from '@/components/ui/language-select';
import { GoogleMapPicker } from '@/components/GoogleMapPicker';
import { HoursOfOperationField } from '@/components/site/HoursOfOperationField';
import { SiteAiInsightsRow } from '@/components/site/SiteAiInsightsRow';
import {
  NO_POWER_EQUIPMENT,
  chargerPlacementOf,
  effectiveLayoutSettings,
  placePowerEquipment,
  positionToBay,
  siteTypeOf,
  type ChargerPlacement,
  type LayoutPowerEquipment,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import { siteRegion } from '@evtivity/lib/site-region';
import type { DesignerSiteType } from '@evtivity/lib/site-layout-design';
import { SiteTypeField } from '@/components/site/SiteTypeField';
import { lotDimensions } from '@/components/layout/regions';
import type { LayoutStation } from '@/components/layout/StationCard';
import { layoutStationCountsOf } from '@/components/layout/site-layout-free';
import {
  CHARGER_PLACEMENT_LABEL,
  SITE_TYPE_LABEL,
  layoutSummary,
} from '@/components/site/site-type';
import type { SiteAiInsightsState } from '@/components/site/SiteAiInsightsRow';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { optionalEmailError } from '@/lib/field-checks';
import { useFormErrors } from '@/hooks/use-form-errors';
import { positionErrors } from '@/lib/position-errors';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useSavedToast } from '@/components/saved-message';
import { formatDateTime } from '@/lib/timezone';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Site extends SiteAiInsightsState {
  /** The site type of the saved layout design, null without one. */
  layoutDesignType?: DesignerSiteType | null;
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  latitude: string | null;
  longitude: string | null;
  timezone: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactIsPublic: boolean;
  hoursOfOperation: string | null;
  reservationsEnabled: boolean;
  freeVendEnabled: boolean;
  freeVendTemplateId21: string | null;
  freeVendTemplateId16: string | null;
  stationMessageLanguage: string | null;
  /** Any station, whatever its state; `stationCount` holds the accepted ones only. */
  hasStations: boolean;
  stationCount: number;
  siteType?: SiteType;
  chargerPlacement?: ChargerPlacement;
  /** What the layout is drawn from; null: the default parking lot. */
  layoutSettings?: SiteLayoutSettings | null;
  /** The site's transformers and energy assets (GET /v1/sites/{id}). */
  powerEquipment?: LayoutPowerEquipment;
  createdAt: string;
  updatedAt: string;
}

export interface SiteDetailsTabProps {
  site: Site;
  siteId: string;
  googleMapsApiKey: string;
  onDelete: () => void;
  /** The delete question opens: the refusal of an earlier try is forgotten. */
  onDeleteOpen: () => void;
  deleteIsPending: boolean;
  /** The failed delete (409 when the site has stations or payments), shown in the dialog. */
  deleteError?: unknown;
}

function siteForm(site: Site, layout: SiteLayoutSettings) {
  return {
    name: site.name,
    address: site.address ?? '',
    city: site.city ?? '',
    state: site.state ?? '',
    postalCode: site.postalCode ?? '',
    country: site.country ?? '',
    latitude: site.latitude ?? '',
    longitude: site.longitude ?? '',
    editTimezone: site.timezone,
    contactName: site.contactName ?? '',
    contactEmail: site.contactEmail ?? '',
    contactPhone: site.contactPhone ?? '',
    contactIsPublic: site.contactIsPublic,
    hoursOfOperation: site.hoursOfOperation ?? '',
    siteType: siteTypeOf(layout),
    placement: chargerPlacementOf(layout),
  };
}

function siteBody(form: ReturnType<typeof siteForm>) {
  // An emptied field is sent as null so the site forgets it (a removed
  // contact email or phone must not stay public).
  const orNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());
  return {
    name: form.name,
    address: orNull(form.address),
    city: orNull(form.city),
    state: orNull(form.state),
    postalCode: orNull(form.postalCode),
    country: orNull(form.country),
    latitude: orNull(form.latitude),
    longitude: orNull(form.longitude),
    ...(form.editTimezone !== '' ? { timezone: form.editTimezone } : {}),
    contactName: orNull(form.contactName),
    contactEmail: orNull(form.contactEmail),
    contactPhone: orNull(form.contactPhone),
    contactIsPublic: form.contactIsPublic,
    hoursOfOperation: orNull(form.hoursOfOperation),
    siteType: form.siteType,
    chargerPlacement: form.placement,
  };
}

export function SiteDetailsTab({
  site,
  siteId,
  googleMapsApiKey,
  onDelete,
  onDeleteOpen,
  deleteIsPending,
  deleteError,
}: SiteDetailsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('sites:write');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  // Without a saved layout the lot, the bays and the chargers follow the stations, so
  // the summary reads them (the Layout tab's query).
  const storedLayout = site.layoutSettings ?? null;
  // The site type of the saved layout: changed in the layout designer only.
  const designType = site.layoutDesignType ?? null;
  const readsStations = designType == null;
  const { data: layoutStations } = useQuery({
    queryKey: ['sites', siteId, 'layout'],
    queryFn: () => api.get<LayoutStation[]>(`/v1/sites/${siteId}/layout`),
    enabled: readsStations && site.hasStations,
  });
  // The lot of the site's region, as the Layout tab places the equipment on it.
  const region = siteRegion(site);
  const layout = useMemo(() => {
    const dims = lotDimensions(region);
    return placePowerEquipment(
      effectiveLayoutSettings(
        storedLayout,
        (layoutStations ?? []).map((s) => positionToBay({ x: s.positionX, y: s.positionY })),
        layoutStations != null ? layoutStationCountsOf(layoutStations) : site.stationCount,
        dims,
      ),
      site.powerEquipment ?? NO_POWER_EQUIPMENT,
      undefined,
      dims,
    );
  }, [storedLayout, layoutStations, site.stationCount, site.powerEquipment, region]);

  const [form, setForm, , base] = useLoadedValues(siteForm(site, layout), undefined, {
    recordId: editing ? site.id : 'closed',
  });
  const {
    name,
    address,
    city,
    state,
    postalCode,
    country,
    latitude,
    longitude,
    editTimezone,
    contactName,
    contactEmail,
    contactPhone,
    contactIsPublic,
    hoursOfOperation,
    siteType,
    placement,
  } = form;
  const setField = fieldSetter(setForm);
  const setName = setField('name');
  const setAddress = setField('address');
  const setCity = setField('city');
  const setState = setField('state');
  const setPostalCode = setField('postalCode');
  const setCountry = setField('country');
  const setLatitude = setField('latitude');
  const setLongitude = setField('longitude');
  const setEditTimezone = setField('editTimezone');
  const setContactName = setField('contactName');
  const setContactEmail = setField('contactEmail');
  const setContactPhone = setField('contactPhone');
  const setContactIsPublic = setField('contactIsPublic');
  const setHoursOfOperation = setField('hoursOfOperation');
  const setSiteType = setField('siteType');
  const setPlacement = setField('placement');

  const stationMessageLanguageMutation = useMutation({
    mutationFn: (language: string | null) =>
      api.patch<Site>(`/v1/sites/${siteId}`, { stationMessageLanguage: language }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<Site>(`/v1/sites/${siteId}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  function startEdit(): void {
    updateMutation.reset();
    setEditing(true);
  }

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = { ...positionErrors(t, latitude, longitude) };
    if (name.trim() === '') {
      errors.name = t('validation.required');
    }
    const emailError = optionalEmailError(t, contactEmail);
    if (emailError != null) errors.contactEmail = emailError;
    return errors;
  }

  const clientErrors = getValidationErrors();
  // A refusal of the server shows at its field, as in the form that creates a site.
  const { errors, saveError } = useFormErrors(updateMutation, clientErrors, {
    name,
    address,
    city,
    state,
    postalCode,
    country,
    latitude,
    longitude,
    timezone: editTimezone,
    contactName,
    contactEmail,
    contactPhone,
    hoursOfOperation,
  });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const {
      siteType: editedType,
      chargerPlacement,
      ...body
    } = changedFields(siteBody(form), siteBody(base));
    updateMutation.mutate({
      ...body,
      // A saved layout sets the type: the form only shows it.
      ...(designType == null && editedType != null ? { siteType: editedType } : {}),
      // A parking lot also sends a changed charger placement.
      ...(designType == null && siteType === 'parking_lot' && chargerPlacement != null
        ? { chargerPlacement }
        : {}),
    });
  }

  return (
    <TabsContent value="details">
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {canWrite && !editing && (
              <EditButton access="sites:write" label={t('common.edit')} onClick={startEdit} />
            )}
            {canWrite && (
              <DisabledWithReason reason={t('sites.removeStationsFirst')} active={site.hasStations}>
                <RemoveButton
                  access="sites:write"
                  label={t('common.delete')}
                  onClick={() => {
                    onDeleteOpen();
                    setDeleteOpen(true);
                  }}
                  disabled={deleteIsPending || site.hasStations}
                />
              </DisabledWithReason>
            )}
          </div>
        }
      >
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <FormField id="edit-name" label={t('common.name')} error={hasSubmitted && errors.name}>
              <Input
                id="edit-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="edit-address"
              label={t('sites.address')}
              error={hasSubmitted && errors.address}
            >
              <Input
                id="edit-address"
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                }}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField id="edit-city" label={t('sites.city')} error={hasSubmitted && errors.city}>
                <Input
                  id="edit-city"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="edit-state"
                label={t('sites.state')}
                error={hasSubmitted && errors.state}
              >
                <Input
                  id="edit-state"
                  value={state}
                  onChange={(e) => {
                    setState(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="edit-postal"
                label={t('sites.postalCode')}
                error={hasSubmitted && errors.postalCode}
              >
                <Input
                  id="edit-postal"
                  value={postalCode}
                  onChange={(e) => {
                    setPostalCode(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="edit-country"
                label={t('sites.country')}
                error={hasSubmitted && errors.country}
              >
                <Input
                  id="edit-country"
                  value={country}
                  onChange={(e) => {
                    setCountry(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="edit-latitude"
                label={t('sites.latitude')}
                error={hasSubmitted && errors.latitude}
              >
                <DecimalInput
                  id="edit-latitude"
                  grouping={false}
                  placeholder="40.7128"
                  value={latitude}
                  onChange={setLatitude}
                  allowNegative
                />
              </FormField>
              <FormField
                id="edit-longitude"
                label={t('sites.longitude')}
                error={hasSubmitted && errors.longitude}
              >
                <DecimalInput
                  id="edit-longitude"
                  grouping={false}
                  placeholder="-74.0060"
                  value={longitude}
                  onChange={setLongitude}
                  allowNegative
                />
              </FormField>
            </div>
            <GoogleMapPicker
              latitude={latitude}
              longitude={longitude}
              onLocationChange={(lat, lng) => {
                setLatitude(lat);
                setLongitude(lng);
              }}
            />
            <FormField
              id="edit-timezone"
              label={t('sites.timezone')}
              error={hasSubmitted && errors.timezone}
            >
              <TimezoneSelect id="edit-timezone" value={editTimezone} onChange={setEditTimezone} />
            </FormField>
            <HoursOfOperationField
              id="edit-hours"
              value={hoursOfOperation}
              onChange={setHoursOfOperation}
              error={hasSubmitted && errors.hoursOfOperation}
            />
            {designType != null ? (
              <DescriptionList>
                <DescriptionItem label={t('sites.layoutSettings.siteType')}>
                  <span className="flex flex-wrap items-center gap-x-3">
                    {t(`layoutDesigner.siteTypes.${designType}`)}
                    <EntityLink
                      to={`/sites/${siteId}?tab=layout`}
                      className="text-link underline-offset-4 hover:underline"
                    >
                      {t('sites.layoutSettings.changeInDesigner')}
                    </EntityLink>
                  </span>
                </DescriptionItem>
              </DescriptionList>
            ) : (
              <SiteTypeField
                id="edit-site-type"
                value={siteType}
                onChange={setSiteType}
                placement={placement}
                onPlacementChange={setPlacement}
              />
            )}
            <div className="border-t pt-4 space-y-4">
              <div>
                <p className="text-sm font-medium">{t('sites.contact')}</p>
                <p className="text-xs text-muted-foreground">{t('sites.contactPublicNote')}</p>
              </div>
              <FormField
                id="edit-contact-name"
                label={t('sites.contactName')}
                error={hasSubmitted && errors.contactName}
              >
                <Input
                  id="edit-contact-name"
                  value={contactName}
                  onChange={(e) => {
                    setContactName(e.target.value);
                  }}
                />
              </FormField>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <FormField
                  id="edit-contact-email"
                  label={t('sites.contactEmail')}
                  error={hasSubmitted && errors.contactEmail}
                >
                  <Input
                    id="edit-contact-email"
                    type="email"
                    value={contactEmail}
                    onChange={(e) => {
                      setContactEmail(e.target.value);
                    }}
                  />
                </FormField>
                <FormField
                  id="edit-contact-phone"
                  label={t('sites.contactPhone')}
                  error={hasSubmitted && errors.contactPhone}
                >
                  <Input
                    id="edit-contact-phone"
                    type="tel"
                    value={contactPhone}
                    onChange={(e) => {
                      setContactPhone(e.target.value);
                    }}
                  />
                </FormField>
              </div>
              <CheckboxField
                id="edit-contact-public"
                label={t('sites.contactIsPublic')}
                labelClassName="cursor-pointer"
                checked={contactIsPublic}
                onChange={(e) => {
                  setContactIsPublic(e.target.checked);
                }}
              />
            </div>
            {updateMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setHasSubmitted(false);
                }}
              />
              <SaveButton access="sites:write" isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('sites.address')}>{site.address ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('sites.city')}>{site.city ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('sites.state')}>{site.state ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('sites.postalCode')}>
              {site.postalCode ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('sites.country')}>{site.country ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('sites.latitude')}>{site.latitude ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('sites.longitude')}>{site.longitude ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('sites.timezone')}>{site.timezone}</DescriptionItem>
            <DescriptionItem
              label={t('sites.hoursOfOperation')}
              valueClassName="whitespace-pre-line"
            >
              {site.hoursOfOperation ?? '-'}
            </DescriptionItem>
            <DescriptionItem
              label={t('sites.layoutSettings.siteType')}
              valueTestId="site-type-value"
            >
              {designType != null
                ? t(`layoutDesigner.siteTypes.${designType}`)
                : t(SITE_TYPE_LABEL[siteTypeOf(layout)])}
            </DescriptionItem>
            {designType == null && siteTypeOf(layout) === 'parking_lot' && (
              <DescriptionItem
                label={t('sites.layoutSettings.chargerPlacement')}
                valueTestId="charger-placement-value"
              >
                {t(CHARGER_PLACEMENT_LABEL[chargerPlacementOf(layout)])}
              </DescriptionItem>
            )}
            <DescriptionItem label={t('sites.layout')}>
              <EntityLink
                to={`/sites/${siteId}?tab=layout`}
                className="text-link underline-offset-4 hover:underline"
                data-testid="site-layout-summary"
              >
                {designType != null ? t('sites.layoutSummary.designed') : layoutSummary(t, layout)}
              </EntityLink>
            </DescriptionItem>
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(site.createdAt, site.timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('common.lastUpdated')}>
              {formatDateTime(site.updatedAt, site.timezone)}
            </DescriptionItem>
            <SiteAiInsightsRow siteId={site.id} site={site} timezone={site.timezone} />
          </DescriptionList>
        )}
      </TabPanel>
      {!editing && (
        <TabPanel title={t('sites.contact')} description={t('sites.contactPublicNote')}>
          <DescriptionList layout="grid">
            <DescriptionItem label={t('sites.contactName')}>
              {site.contactName ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('sites.contactEmail')}>
              {site.contactEmail ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('sites.contactPhone')}>
              {site.contactPhone ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('sites.contactIsPublic')}>
              {site.contactIsPublic ? t('common.yes') : t('common.no')}
            </DescriptionItem>
          </DescriptionList>
        </TabPanel>
      )}
      {!editing && (
        <TabPanel
          title={t('sites.stationMessageLanguage')}
          description={t('sites.stationMessageLanguageDescription')}
        >
          <Select
            aria-label={t('sites.stationMessageLanguage')}
            value={site.stationMessageLanguage ?? ''}
            onChange={(e) => {
              const val = e.target.value;
              stationMessageLanguageMutation.mutate(val === '' ? null : val);
            }}
            disabled={!canWrite || stationMessageLanguageMutation.isPending}
            className="max-w-sm"
          >
            <option value="">{t('sites.stationMessageLanguageDefault')}</option>
            {LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </Select>
          {stationMessageLanguageMutation.isError && (
            <SaveError error={stationMessageLanguageMutation.error} className="mt-2" />
          )}
        </TabPanel>
      )}
      {googleMapsApiKey !== '' && site.latitude != null && site.longitude != null && (
        <TabPanel title={t('sites.map')}>
          <div className="overflow-hidden rounded-md">
            <iframe
              title={t('sites.map')}
              width="100%"
              height="400"
              style={{ border: 0 }}
              loading="lazy"
              src={`https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(googleMapsApiKey)}&q=${encodeURIComponent(site.latitude)},${encodeURIComponent(site.longitude)}&zoom=15`}
            />
          </div>
        </TabPanel>
      )}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('sites.deleteSiteTitle')}
        description={t('sites.deleteSiteDescription', { name: site.name })}
        confirmLabel={t('common.delete')}
        isPending={deleteIsPending}
        onConfirm={() => {
          onDelete();
          return false;
        }}
      >
        {deleteError != null && <SaveError error={deleteError} />}
      </ConfirmDialog>
    </TabsContent>
  );
}
