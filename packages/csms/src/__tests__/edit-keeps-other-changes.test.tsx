// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Two people edit one record. The page is open for editing, another person
 * saves another field, and this person saves: the save holds the edited field
 * only, whether the page has read the record again or not, so the other change
 * stays. An open form shows the other change once the page read it.
 */

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('react-i18next', async (orig) => ({
  ...(await orig<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: apiMock,
}));

import { useAuth } from '@/lib/auth';
import { TariffDetail } from '@/pages/TariffDetail';
import { PricingGroupDetailsTab } from '@/components/pricing/PricingGroupDetailsTab';
import { SiteDetailsTab } from '@/components/site/SiteDetailsTab';
import { StationInfoTab } from '@/components/station/StationInfoTab';
import { DriverDetailsTab } from '@/components/driver/DriverDetailsTab';
import { FleetDetailsTab } from '@/components/fleet/FleetDetailsTab';
import { UserDetailsTab } from '@/components/user/UserDetailsTab';
import { TokenDetailsTab } from '@/components/token/TokenDetailsTab';
import { FleetUsageLimitsCard } from '@/components/fleet/FleetUsageLimitsCard';
import { UserPermissionsTab } from '@/components/user/UserPermissionsTab';
import { SiteElectricityRatesTab } from '@/components/SiteElectricityRatesTab';
import { VehicleDetail } from '@/pages/VehicleDetail';
import { SiteDataPlanCard } from '@/components/site/SiteDataPlanCard';
import { LegalRequirementCard } from '@/components/legal/LegalRequirementCard';
import { PartnerRolesCard } from '@/components/roaming/PartnerRolesCard';
import { StationImages } from '@/components/StationImages';
import { OcppEvents } from '@/pages/OcppEvents';
import { OCPP_COMMON_EVENTS } from '@/lib/template-variables';
import { Tabs } from '@/components/ui/tabs';

const AT = '2026-12-01T00:00:00.000Z';
type Row = Record<string, unknown>;

/** Every GET by its path; a list or an empty record for what a test does not name. */
let replies: Record<string, unknown> = {};

beforeEach(() => {
  replies = {};
  apiMock.get.mockImplementation((url: string) => {
    const path = url.split('?')[0] ?? url;
    return Promise.resolve(replies[path] ?? (/s$|-history$/.test(path) ? [] : {}));
  });
  apiMock.patch.mockResolvedValue({});
  apiMock.put.mockResolvedValue([]);
  useAuth.setState({
    isAuthenticated: true,
    permissions: [
      'pricing:write',
      'sites:write',
      'stations:write',
      'drivers:write',
      'fleets:write',
      'payments:write',
      'payments:read',
      'users:write',
      'tokens:write',
      'fleetCards:write',
    ],
    hasAllSiteAccess: true,
  } as never);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(element: React.JSX.Element, path = '/', route = '/'): (n: React.JSX.Element) => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (inner: React.JSX.Element): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path={route}
            element={
              <Tabs value="details" onValueChange={vi.fn()}>
                {inner}
              </Tabs>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree(element));
  reread = () => client.invalidateQueries();
  return (next) => {
    view.rerender(tree(next));
  };
}
/** The page reads its records again. */
let reread: () => Promise<void> = () => Promise.resolve();

const input = (id: string): HTMLInputElement => {
  const element = document.getElementById(id);
  if (element == null) throw new Error(`no field ${id}`);
  return element as HTMLInputElement;
};
const type = (id: string, value: string): void => {
  fireEvent.change(input(id), { target: { value } });
};
const edit = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
};
const save = (id: string): void => {
  fireEvent.submit(input(id).closest('form') as HTMLFormElement);
};

const group = { id: 'pgr_1', name: 'Public', description: 'Old', createdAt: AT, updatedAt: AT };
const site = {
  id: 'sit_1',
  name: 'Depot',
  address: 'Old street 1',
  timezone: 'UTC',
  contactIsPublic: false,
  hasStations: false,
  stationCount: 0,
  createdAt: AT,
  updatedAt: AT,
};
const station = {
  id: 'sta_1',
  stationId: 'CS-1',
  siteId: 'sit_1',
  siteName: 'Depot',
  model: 'M1',
  serialNumber: 'S1',
  isSimulator: false,
  latitude: null,
  longitude: null,
  status: 'available',
  onboardingStatus: 'accepted',
  createdAt: AT,
  updatedAt: AT,
};
const driver = {
  id: 'drv_1',
  firstName: 'Ada',
  lastName: 'Old',
  email: 'ada@example.com',
  phone: null,
  language: 'en',
  isActive: true,
  createdAt: AT,
  updatedAt: AT,
};
const fleet = { id: 'flt_1', name: 'Vans', description: 'Old', createdAt: AT, updatedAt: AT };
const user = {
  id: 'usr_1',
  email: 'op@example.com',
  firstName: 'Op',
  lastName: 'Old',
  phone: null,
  roleId: 'rol_1',
  isActive: true,
  hasAllSiteAccess: false,
  siteIds: ['sit_1'],
  accessScope: 'sites',
  lastLoginAt: null,
  createdAt: AT,
  updatedAt: AT,
};
const token = {
  id: 'dtk_1',
  driverId: null,
  idToken: 'CARD-1',
  tokenType: 'ISO14443',
  label: 'Old',
  isActive: true,
  prepaidBalanceCents: null,
  createdAt: AT,
  updatedAt: AT,
};

/** page, element of a record, the edited input, the other input, the field another person changes. */
const PAGES: [string, (over: Row) => React.JSX.Element, string, string, string, string][] = [
  [
    'pricing group',
    (over) => (
      <PricingGroupDetailsTab
        group={{ ...group, ...over } as never}
        timezone="UTC"
        onDeleted={vi.fn()}
      />
    ),
    'edit-name',
    'edit-description',
    'name',
    'description',
  ],
  [
    'site',
    (over) => (
      <SiteDetailsTab
        site={{ ...site, ...over } as never}
        siteId="sit_1"
        googleMapsApiKey=""
        onDelete={vi.fn()}
        onDeleteOpen={vi.fn()}
        deleteIsPending={false}
      />
    ),
    'edit-name',
    'edit-address',
    'name',
    'address',
  ],
  [
    'station',
    (over) => (
      <StationInfoTab
        station={{ ...station, ...over } as never}
        stationId="sta_1"
        siteTimezone="UTC"
      />
    ),
    'edit-model',
    'edit-serial',
    'model',
    'serialNumber',
  ],
  [
    'driver',
    (over) => <DriverDetailsTab driver={{ ...driver, ...over }} timezone="UTC" />,
    'edit-first',
    'edit-last',
    'firstName',
    'lastName',
  ],
  [
    'fleet',
    (over) => <FleetDetailsTab fleetId="flt_1" fleet={{ ...fleet, ...over }} />,
    'edit-name',
    'edit-desc',
    'name',
    'description',
  ],
  [
    'user',
    (over) => (
      <UserDetailsTab
        user={{ ...user, ...over } as never}
        userId="usr_1"
        roles={[{ id: 'rol_1', name: 'operator' }]}
        canAdminister
      />
    ),
    'edit-first',
    'edit-last',
    'firstName',
    'lastName',
  ],
  [
    'token',
    (over) => <TokenDetailsTab token={{ ...token, ...over } as never} timezone="UTC" />,
    'edit-idToken',
    'edit-label',
    'idToken',
    'label',
  ],
];

describe('two people edit one record', () => {
  it.each(PAGES)(
    'the save of one keeps what the other changed (%s)',
    async (_page, element, edited, other, field, otherField) => {
      show(element({}));
      edit();
      type(edited, 'Mine');
      // Not read again yet.
      save(edited);
      await waitFor(() => {
        expect(apiMock.patch).toHaveBeenCalledTimes(1);
      });
      expect(apiMock.patch.mock.calls[0]?.[1]).toEqual({ [field]: 'Mine' });
      cleanup();
      apiMock.patch.mockClear();

      const again = show(element({}));
      edit();
      type(edited, 'Mine');
      again(element({ [otherField]: 'Theirs' }));
      expect(input(other).value).toBe('Theirs');
      expect(input(edited).value).toBe('Mine');
      save(edited);
      await waitFor(() => {
        expect(apiMock.patch).toHaveBeenCalledTimes(1);
      });
      expect(apiMock.patch.mock.calls[0]?.[1]).toEqual({ [field]: 'Mine' });
    },
  );

  it('a price another person changed stays (tariff)', async () => {
    const path = '/v1/pricing-groups/pgr_1/tariffs/trf_1';
    const tariff = {
      id: 'trf_1',
      pricingGroupId: 'pgr_1',
      name: 'Standard',
      pricePerKwh: '0.30',
      pricePerMinute: null,
      pricePerSession: '1.00',
      isActive: true,
      idleFeePricePerMinute: null,
      reservationFeePerMinute: null,
      taxRate: '0.19',
      restrictions: null,
      priority: 0,
      isDefault: true,
      chargingType: 'both',
      siteIds: null,
      createdAt: AT,
      updatedAt: AT,
    };
    replies = { [path]: tariff };
    show(<TariffDetail />, '/pricing/pgr_1/tariffs/trf_1', '/pricing/:id/tariffs/:tariffId');
    await screen.findAllByText('Standard');
    edit();
    type('edit-session', '2.00');
    // Another person sets the price per kWh; the page has not read it.
    save('edit-session');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(path, { pricePerSession: '2.00' });
    });

    // The save closed the form; the next one is open while the page reads the change.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'common.edit' })).not.toBeNull();
    });
    edit();
    type('edit-session', '3.00');
    replies = { [path]: { ...tariff, pricePerKwh: '0.45' } };
    await act(() => reread());
    await waitFor(() => {
      expect(input('edit-kwh').value).toBe('0.45');
    });
    expect(input('edit-session').value).toBe('3.00');
    save('edit-session');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenLastCalledWith(path, { pricePerSession: '3.00' });
    });
  });

  it('a change to DC clears the current limit with it (tariff)', async () => {
    const path = '/v1/pricing-groups/pgr_1/tariffs/trf_1';
    replies = {
      [path]: {
        id: 'trf_1',
        name: 'Standard',
        isActive: true,
        restrictions: null,
        priority: 0,
        chargingType: 'both',
        siteIds: null,
        createdAt: AT,
        updatedAt: AT,
      },
    };
    show(<TariffDetail />, '/pricing/pgr_1/tariffs/trf_1', '/pricing/:id/tariffs/:tariffId');
    await screen.findAllByText('Standard');
    edit();
    type('edit-charging-type', 'dc');
    save('edit-name');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(path, { chargingType: 'dc', maxCurrentA: null });
    });
  });

  it('an electricity rate keeps the price another person set', async () => {
    const rates = '/v1/sites/sit_1/electricity-rates';
    const rate = { id: 7, name: 'Night', ratePerKwh: 0.2, restrictions: null, priority: 0 };
    replies = { [rates]: { data: [rate], total: 1 } };
    show(<SiteElectricityRatesTab siteId="sit_1" siteName="Depot" />);
    await screen.findByText('Night');
    edit();
    type('rate-name', 'Late');
    replies = { [rates]: { data: [{ ...rate, ratePerKwh: 0.25 }], total: 1 } };
    await act(() => reread());
    await waitFor(() => {
      expect(input('rate-value').value).toBe('0.25');
    });
    save('rate-name');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(`${rates}/7`, { name: 'Late' });
    });
  });

  it('a vehicle keeps the plate another person entered', async () => {
    const path = '/v1/drivers/drv_1/vehicles/veh_1';
    const vehicle = { id: 'veh_1', make: 'VW', model: 'ID.4', year: '2024', licensePlate: 'A 1' };
    replies = {
      [path]: vehicle,
      '/v1/vehicles/lookup': { makes: [], models: [] },
      '/v1/drivers/drv_1': driver,
    };
    show(<VehicleDetail />, '/drivers/drv_1/vehicles/veh_1', '/drivers/:id/vehicles/:vehicleId');
    await screen.findAllByText('ID.4');
    edit();
    type('edit-year', '2025');
    save('edit-year');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(path, { year: '2025' });
    });
  });

  it('a usage limit keeps the ones another person set', async () => {
    const path = '/v1/fleets/flt_1/usage-limits';
    const limits = {
      dailySessionLimit: 5,
      concurrentSessionLimit: 2,
      monthlyEnergyLimitKwh: null,
      monthlySpendLimitCents: null,
      memberMonthlySpendLimitCents: null,
      usageAlertPercent: 80,
      usage: [],
    };
    replies = { [path]: limits };
    show(<FleetUsageLimitsCard fleetId="flt_1" />);
    await screen.findByText('80');
    edit();
    type('fleet-usage-daily', '6');
    replies = { [path]: { ...limits, concurrentSessionLimit: 9 } };
    await act(() => reread());
    save('fleet-usage-daily');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(path, { dailySessionLimit: 6 });
    });
  });

  it('a permission save names what was loaded, so the API keeps the change of another person', async () => {
    const path = '/v1/users/usr_1/permissions';
    replies = { [path]: ['sites:read', 'payments:read'] };
    show(<UserPermissionsTab userId="usr_1" canEdit />);
    await screen.findByRole('button', { name: 'common.edit' });
    edit();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      const [, body] = apiMock.put.mock.calls[0] as [string, Record<string, unknown>];
      expect(body).toMatchObject({ base: { permissions: ['sites:read', 'payments:read'] } });
    });
  });

  it('a list applies the picks of one person to the change of the other', async () => {
    const card = (approvedRoles: string[]): React.JSX.Element => (
      <PartnerRolesCard
        partnerId="ocp_1"
        declaredRoles={[]}
        approvedRoles={approvedRoles}
        rolesApprovedAt={AT}
        canWrite
      />
    );
    const next = show(card(['CPO']));
    fireEvent.click(screen.getByLabelText('HUB'));
    next(card(['CPO', 'EMSP']));
    expect(screen.getByLabelText<HTMLInputElement>('HUB').checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('EMSP').checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/ocpi/partners/ocp_1', {
        approvedRoles: ['CPO', 'EMSP', 'HUB'],
        base: { approvedRoles: ['CPO', 'EMSP'] },
      });
    });
  });
});

describe('a page with one field, read again while it is open', () => {
  it('follows the stored value until the field is edited', () => {
    const next = show(<SiteDataPlanCard siteId="sit_1" dataPlan={null} />);
    const saveButton = (): HTMLButtonElement =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'common.save' });
    // Another person picks a plan: it shows, and Save has nothing to put back.
    next(<SiteDataPlanCard siteId="sit_1" dataPlan="cellular" />);
    expect(input('site-data-plan').value).toBe('cellular');
    expect(saveButton().disabled).toBe(true);
    // What is picked here stays.
    type('site-data-plan', '');
    next(<SiteDataPlanCard siteId="sit_1" dataPlan="wifi_or_wired" />);
    expect(input('site-data-plan').value).toBe('');
  });

  it('keeps a pick when the stored value changes', () => {
    const card = (requirement: 'none' | 'acknowledge' | 'accept'): React.JSX.Element => (
      <LegalRequirementCard documentKey="rules" requirement={requirement} canWrite />
    );
    const next = show(card('none'));
    type('legal-requirement-rules', 'accept');
    next(card('acknowledge'));
    expect(input('legal-requirement-rules').value).toBe('accept');
  });

  it('keeps the caption that is being typed, and sends the tags with the ones it showed', async () => {
    const image = {
      id: 5,
      stationId: 'sta_1',
      fileName: 'a.jpg',
      fileSize: 1,
      contentType: 'image/jpeg',
      s3Key: 'k',
      s3Bucket: 'b',
      caption: 'Front',
      tags: ['front'],
      isDriverVisible: false,
      isMainImage: true,
      sortOrder: 0,
      uploadedBy: null,
      createdAt: AT,
    };
    replies = { '/v1/stations/sta_1/images': [image] };
    show(<StationImages stationId="sta_1" />);
    const caption = await screen.findByDisplayValue<HTMLInputElement>('Front');
    fireEvent.change(caption, { target: { value: 'Front of the' } });
    replies = { '/v1/stations/sta_1/images': [{ ...image, caption: 'Theirs' }] };
    await act(async () => {
      await reread();
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(caption.value).toBe('Front of the');
    fireEvent.click(screen.getByRole('button', { name: /remove/i }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/stations/sta_1/images/5', {
        tags: [],
        base: { tags: ['front'] },
      });
    });
  });

  it('keeps the event recipient that is being typed, and shows a new one otherwise', async () => {
    const eventType = OCPP_COMMON_EVENTS[0] ?? '';
    const answers = (recipient: string): void => {
      replies = {
        '/v1/ocpp-event-settings': [
          { id: 1, eventType, recipient, channel: 'email', templateHtml: null, language: 'en' },
        ],
      };
    };
    const readAgain = async (recipient: string): Promise<void> => {
      answers(recipient);
      await act(async () => {
        await reread();
        // The query tells the page in a timer of its own.
        await new Promise((done) => setTimeout(done, 0));
      });
    };
    answers('a@example.com');
    show(<OcppEvents />);
    fireEvent.click(screen.getAllByText(eventType)[0] as HTMLElement);
    const field = await screen.findByDisplayValue<HTMLInputElement>('a@example.com');
    await readAgain('b@example.com');
    expect(field.value).toBe('b@example.com');
    fireEvent.change(field, { target: { value: 'mine@exam' } });
    await readAgain('theirs@example.com');
    expect(field.value).toBe('mine@exam');
  });
});
