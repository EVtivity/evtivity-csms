// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  SUPPORT_CASE_CATEGORIES,
  SUPPORT_CASE_PRIORITIES,
} from '@evtivity/lib/support-case-options';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SearchCombobox } from '@/components/ui/search-combobox';
import { Select } from '@/components/ui/select';
import { UserCombobox } from '@/components/user-combobox';
import { Card, CardContent } from '@/components/ui/card';
import { DriverCombobox } from '@/components/driver-combobox';
import { useFormErrors } from '@/hooks/use-form-errors';
import { StationCombobox, type StationSelection } from '@/components/station-combobox';
import { useCanPickStations } from '@/components/picker-lookups';
import { focusAfterRemove } from '@/lib/focus-after-remove';
import { api } from '@/lib/api';
import { useHasAllSiteAccess } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { useCanReadSource } from '@/navigation/route-access';
import { sessionLabel, sessionSearchQuery } from '@/lib/session-label';
import { useCreatedToast } from '@/components/saved-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { RemovableChip } from '@/components/ui/removable-chip';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface SupportCase {
  id: string;
}

interface SessionResult {
  id: string;
  transactionId: string | null;
  stationName: string | null;
  startedAt: string | null;
  siteTimezone?: string | null;
}

export function SupportCaseCreate(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<string>('general_inquiry');
  const [priority, setPriority] = useState<string>('medium');
  const [selectedDriver, setSelectedDriver] = useState<{ id: string; name: string } | null>(null);
  const [assignedTo, setAssignedTo] = useState('');
  const [selectedSessions, setSelectedSessions] = useState<SessionResult[]>([]);
  const [sessionSearchText, setSessionSearchText] = useState('');
  const [station, setStation] = useState<StationSelection | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // A case without a station and a session belongs to no site: a user of some sites could not
  // open it.
  const needsSite = !useHasAllSiteAccess();
  const canPickStations = useCanPickStations();
  const canReadSessions = useCanReadSource('/sessions');
  const canReadUsers = useCanReadSource('/users');

  const sessionQuery = useQuery({
    queryKey: ['session-search-create', sessionSearchText, selectedDriver?.id],
    queryFn: () =>
      api.get<{ data: SessionResult[] }>(
        `/v1/sessions?${sessionSearchQuery(sessionSearchText, selectedDriver?.id)}`,
      ),
    enabled: sessionSearchText.length >= 2,
  });
  const sessionResults = sessionQuery.data;

  const createMutation = useCreateMutation({
    mutationFn: (data: Record<string, unknown>) => api.post<SupportCase>('/v1/support-cases', data),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
      createdToast();
      void navigate(`/support-cases/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (subject.trim() === '') errors.subject = t('validation.required');
    if (description.trim() === '') errors.description = t('validation.required');
    if (needsSite && station == null && selectedSessions.length === 0) {
      errors.stationId = t('errors.SUPPORT_CASE_SITE_REQUIRED');
    }
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    subject,
    description,
    category,
    priority,
    driverId: selectedDriver?.id,
    assignedTo,
    stationId: station?.id,
    sessionIds: selectedSessions.map((s) => s.id),
  });
  const siteError = hasSubmitted && errors.stationId;

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: Record<string, unknown> = {
      subject: subject.trim(),
      description: description.trim(),
      category,
      priority,
    };
    if (selectedDriver != null) body.driverId = selectedDriver.id;
    if (assignedTo !== '') body.assignedTo = assignedTo;
    if (station != null) body.stationId = station.id;
    if (selectedSessions.length > 0) body.sessionIds = selectedSessions.map((s) => s.id);
    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo="/support-cases" title={t('supportCases.createCase')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField
              id="subject"
              label={t('supportCases.subject')}
              help={t('supportCases.driverSeesText')}
              error={hasSubmitted && errors.subject}
            >
              <Input
                id="subject"
                value={subject}
                maxLength={255}
                invalid={hasSubmitted && errors.subject != null}
                onChange={(e) => {
                  setSubject(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="description"
              label={t('supportCases.description')}
              help={t('supportCases.driverSeesText')}
              error={hasSubmitted && errors.description}
            >
              <Textarea
                id="description"
                value={description}
                maxLength={5000}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
                aria-invalid={hasSubmitted && errors.description ? true : undefined}
                rows={3}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="case-category-select"
                label={t('supportCases.category')}
                error={hasSubmitted && errors.category}
              >
                <Select
                  id="case-category-select"
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                  }}
                >
                  {SUPPORT_CASE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {t(`supportCases.categories.${c}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField
                id="case-priority-select"
                label={t('supportCases.priority')}
                error={hasSubmitted && errors.priority}
              >
                <Select
                  id="case-priority-select"
                  value={priority}
                  onChange={(e) => {
                    setPriority(e.target.value);
                  }}
                >
                  {SUPPORT_CASE_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {t(`supportCases.priorities.${p}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <FormField id="support-cases-driver" label={t('supportCases.driver')}>
              <DriverCombobox
                id="support-cases-driver"
                value={selectedDriver}
                onSelect={(driver) => {
                  // A session of another driver cannot be linked to the case.
                  if (driver?.id !== selectedDriver?.id) setSelectedSessions([]);
                  setSelectedDriver(driver);
                }}
              />
            </FormField>
            {(canPickStations || needsSite) && (
              <FormField
                id="case-station"
                label={t('supportCases.station')}
                // The error is the same sentence.
                help={needsSite && !siteError ? t('supportCases.siteNeeded') : undefined}
                error={siteError}
              >
                <StationCombobox id="case-station" value={station} onSelect={setStation} />
              </FormField>
            )}
            {canReadSessions && (
              <FormField
                id="case-session-search"
                label={t('supportCases.linkedSessions')}
                as="custom"
                error={hasSubmitted && errors.sessionIds}
              >
                {selectedSessions.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-2">
                    {selectedSessions.map((s) => {
                      const label = sessionLabel(
                        t,
                        {
                          stationOcppId: s.stationName,
                          startedAt: s.startedAt,
                          transactionId: s.transactionId,
                        },
                        s.siteTimezone ?? timezone,
                      );
                      return (
                        <RemovableChip
                          key={s.id}
                          removeLabel={`${t('supportCases.removeSession')}: ${label}`}
                          onRemove={(e) => {
                            focusAfterRemove(e.currentTarget.parentElement, 'case-session-search');
                            setSelectedSessions((prev) => prev.filter((p) => p.id !== s.id));
                          }}
                        >
                          <span className="font-medium">{label}</span>
                        </RemovableChip>
                      );
                    })}
                  </div>
                )}
                <SearchCombobox
                  id="case-session-search"
                  query={sessionSearchText}
                  onQueryChange={setSessionSearchText}
                  searched={sessionResults != null && sessionSearchText.length >= 2}
                  loadError={
                    sessionQuery.isLoadingError
                      ? {
                          message: getErrorMessage(
                            sessionQuery.error,
                            t,
                            'supportCases.sessionsLoadFailed',
                          ),
                          onRetry: () => {
                            void sessionQuery.refetch();
                          },
                        }
                      : null
                  }
                  items={
                    sessionSearchText.length >= 2
                      ? (sessionResults?.data ?? []).filter(
                          (s) => !selectedSessions.some((sel) => sel.id === s.id),
                        )
                      : []
                  }
                  getKey={(s) => s.id}
                  placeholder={t('supportCases.searchSessionPlaceholder')}
                  onSelect={(s) => {
                    setSelectedSessions((prev) => [...prev, s]);
                    setSessionSearchText('');
                  }}
                  renderItem={(s) => {
                    // The transaction number, the station and the start time tell
                    // two results apart; the internal session id is not shown.
                    const primary =
                      s.transactionId != null && s.transactionId !== ''
                        ? `#${s.transactionId}`
                        : t('common.sessionFallback');
                    const station = s.stationName ?? '';
                    const startedLabel =
                      s.startedAt != null
                        ? formatDateTime(s.startedAt, s.siteTimezone ?? timezone)
                        : '';
                    return (
                      <div className="text-xs">
                        <div className="font-medium">{primary}</div>
                        <div className="text-muted-foreground">
                          {[station, startedLabel].filter((x) => x !== '').join(' · ')}
                        </div>
                      </div>
                    );
                  }}
                />
              </FormField>
            )}
            {canReadUsers && (
              <FormField
                id="case-assigned-to-select"
                label={t('supportCases.assignedTo')}
                error={hasSubmitted && errors.assignedTo}
              >
                <UserCombobox
                  id="case-assigned-to-select"
                  value={assignedTo}
                  onChange={(id) => {
                    setAssignedTo(id);
                  }}
                />
              </FormField>
            )}
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/support-cases');
                }}
              />
              <CreateButton
                access="support:write"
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
