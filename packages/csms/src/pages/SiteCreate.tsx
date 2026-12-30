// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { TimezoneSelect } from '@/components/ui/timezone-select';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { GoogleMapPicker } from '@/components/GoogleMapPicker';
import { HoursOfOperationField } from '@/components/site/HoursOfOperationField';
import { SiteTypeField } from '@/components/site/SiteTypeField';
import type { ChargerPlacement, SiteType } from '@evtivity/lib/site-layout';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { optionalEmailError } from '@/lib/field-checks';
import { positionErrors } from '@/lib/position-errors';
import { api } from '@/lib/api';
import { useCreatedToast } from '@/components/saved-message';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Site {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  timezone: string | null;
}

export function SiteCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [country, setCountry] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [timezone, setTimezone] = useState('America/New_York');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactIsPublic, setContactIsPublic] = useState(false);
  const [hoursOfOperation, setHoursOfOperation] = useState('');
  const [siteType, setSiteType] = useState<SiteType>('parking_lot');
  const [placement, setPlacement] = useState<ChargerPlacement>('islands');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: Record<string, string>) => api.post<Site>('/v1/sites', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      createdToast();
      void navigate(`/sites/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = { ...positionErrors(t, latitude, longitude) };
    if (!name.trim()) errors.name = t('validation.required');
    const emailError = optionalEmailError(t, contactEmail);
    if (emailError != null) errors.contactEmail = emailError;
    return errors;
  }

  // Merge client-side checks with any field-level errors the API returned on
  // the last submission so server-rejected inputs surface next to the input
  // they came from (rather than as a generic "Validation error" banner).
  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    name,
    address,
    city,
    state,
    postalCode,
    country,
    latitude,
    longitude,
    timezone,
    siteType,
    chargerPlacement: placement,
    contactName,
    contactEmail,
    contactPhone,
    contactIsPublic,
    hoursOfOperation,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: Record<string, string> = { name };
    if (address.trim() !== '') body['address'] = address;
    if (city.trim() !== '') body['city'] = city;
    if (state.trim() !== '') body['state'] = state;
    if (postalCode.trim() !== '') body['postalCode'] = postalCode;
    if (country.trim() !== '') body['country'] = country;
    if (latitude.trim() !== '') body['latitude'] = latitude;
    if (longitude.trim() !== '') body['longitude'] = longitude;
    body['timezone'] = timezone;
    body['siteType'] = siteType;
    if (siteType === 'parking_lot') body['chargerPlacement'] = placement;
    if (contactName.trim() !== '') body['contactName'] = contactName;
    if (contactEmail.trim() !== '') body['contactEmail'] = contactEmail.trim();
    if (contactPhone.trim() !== '') body['contactPhone'] = contactPhone;
    (body as Record<string, unknown>)['contactIsPublic'] = contactIsPublic;
    if (hoursOfOperation.trim() !== '') body['hoursOfOperation'] = hoursOfOperation.trim();
    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo="/sites" title={t('sites.createSite')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField id="site-name" label={t('common.name')} error={hasSubmitted && errors.name}>
              <Input
                id="site-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="site-address"
              label={t('sites.address')}
              error={hasSubmitted && errors.address}
            >
              <Input
                id="site-address"
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                }}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField id="site-city" label={t('sites.city')} error={hasSubmitted && errors.city}>
                <Input
                  id="site-city"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="site-state"
                label={t('sites.state')}
                error={hasSubmitted && errors.state}
              >
                <Input
                  id="site-state"
                  value={state}
                  onChange={(e) => {
                    setState(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="site-postal"
                label={t('sites.postalCode')}
                error={hasSubmitted && errors.postalCode}
              >
                <Input
                  id="site-postal"
                  value={postalCode}
                  onChange={(e) => {
                    setPostalCode(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="site-country"
                label={t('sites.country')}
                error={hasSubmitted && errors.country}
              >
                <Input
                  id="site-country"
                  value={country}
                  onChange={(e) => {
                    setCountry(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="site-latitude"
                label={t('sites.latitude')}
                error={hasSubmitted && errors.latitude}
              >
                <DecimalInput
                  id="site-latitude"
                  grouping={false}
                  placeholder="40.7128"
                  value={latitude}
                  onChange={setLatitude}
                  allowNegative
                />
              </FormField>
              <FormField
                id="site-longitude"
                label={t('sites.longitude')}
                error={hasSubmitted && errors.longitude}
              >
                <DecimalInput
                  id="site-longitude"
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
              id="site-timezone"
              label={t('sites.timezone')}
              error={hasSubmitted && errors.timezone}
            >
              <TimezoneSelect id="site-timezone" value={timezone} onChange={setTimezone} />
            </FormField>
            <HoursOfOperationField
              id="site-hours"
              value={hoursOfOperation}
              onChange={setHoursOfOperation}
              error={hasSubmitted && errors.hoursOfOperation}
            />
            <SiteTypeField
              id="site-type"
              value={siteType}
              onChange={setSiteType}
              placement={placement}
              onPlacementChange={setPlacement}
            />
            <div className="border-t pt-4 space-y-4">
              <div>
                <p className="text-sm font-medium">{t('sites.contact')}</p>
                <p className="text-xs text-muted-foreground">{t('sites.contactPublicNote')}</p>
              </div>
              <FormField
                id="site-contact-name"
                label={t('sites.contactName')}
                error={hasSubmitted && errors.contactName}
              >
                <Input
                  id="site-contact-name"
                  value={contactName}
                  onChange={(e) => {
                    setContactName(e.target.value);
                  }}
                />
              </FormField>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <FormField
                  id="site-contact-email"
                  label={t('sites.contactEmail')}
                  error={hasSubmitted && errors.contactEmail}
                >
                  <Input
                    id="site-contact-email"
                    type="email"
                    value={contactEmail}
                    onChange={(e) => {
                      setContactEmail(e.target.value);
                    }}
                  />
                </FormField>
                <FormField
                  id="site-contact-phone"
                  label={t('sites.contactPhone')}
                  error={hasSubmitted && errors.contactPhone}
                >
                  <Input
                    id="site-contact-phone"
                    type="tel"
                    value={contactPhone}
                    onChange={(e) => {
                      setContactPhone(e.target.value);
                    }}
                  />
                </FormField>
              </div>
              <CheckboxField
                id="site-contact-public"
                label={t('sites.contactIsPublic')}
                labelClassName="cursor-pointer"
                checked={contactIsPublic}
                onChange={(e) => {
                  setContactIsPublic(e.target.checked);
                }}
              />
            </div>
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/sites');
                }}
              />
              <CreateButton
                access="sites:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
