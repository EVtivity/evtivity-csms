// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/content-state';
import { DisclosureButton } from '@/components/ui/disclosure-button';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { StatTile } from '@/components/ui/stat-tile';
import { StatusDot } from '@/components/ui/status-dot';
import { Tooltip } from '@/components/ui/tooltip';
import { ChartCard } from '@/components/charts/ChartCard';
import { LoadingLogo } from '@/components/loading-logo';
import { api } from '@/lib/api';
import { NotRenewedNotice } from '@/components/charger-certificates/NotRenewedNotice';
import { useAuth, useHasAllSiteAccess, useHasPermission, useIsFleetUser } from '@/lib/auth';
import { EnergyChart } from '@/components/charts/EnergyChart';
import { SessionsChart } from '@/components/charts/SessionsChart';
import { Sparkline } from '@/components/charts/Sparkline';
import { SecurityEventsCard } from '@/components/charts/SecurityEventsCard';
import { StationStatusChart } from '@/components/charts/StationStatusChart';
import { UtilizationChart } from '@/components/charts/UtilizationChart';
import { PeakUsageChart } from '@/components/charts/PeakUsageChart';
import { StationMapChart } from '@/components/charts/StationMapChart';
import { RevenueChart } from '@/components/charts/RevenueChart';
import { ALL_SESSIONS_SORT_KEYS, SessionsTable } from '@/components/SessionsTable';
import { Pagination } from '@/components/ui/pagination';
import { ScrollSnapRow } from '@/components/ui/scroll-snap-row';
import type { Session, SessionSortKey } from '@/components/SessionsTable';
import { zonedDay } from '@evtivity/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { PaymentBreakdownChart } from '@/components/charts/PaymentBreakdownChart';
import { queryState, type QueryState } from '@/components/charts/ChartBody';
import { DateRangeControl } from '@/components/DateRangeControl';
import { useDateRange } from '@/hooks/useDateRange';
import { CHART_MAX_RANGE_DAYS } from '@/lib/date-range';
import { usePlacedBeside } from '@/hooks/use-placed-beside';
import { useUpdateCheck } from '@/hooks/use-update-check';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { sessionSortTexts } from '@/lib/sort-texts';
import { ActiveInsightsWidget } from '@/components/ai/insights/ActiveInsightsWidget';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useDashboardLayout } from '@/hooks/use-dashboard-layout';
import { SortableZone } from '@/components/dashboard/SortableZone';
import { AccessRefused } from '@/components/AccessRefused';
import { SortableWidget } from '@/components/dashboard/SortableWidget';
import { SiteLayoutWidget } from '@/components/dashboard/SiteLayoutWidget';
import { LoadManagementWidget } from '@/components/dashboard/LoadManagementWidget';
import { FleetInvoicesWidget } from '@/components/dashboard/FleetInvoicesWidget';
import { FleetChargingSessionsWidget } from '@/components/dashboard/FleetChargingSessionsWidget';
import { FinanceSection } from '@/components/dashboard/FinanceSection';
import { FinanceRevenueWidget } from '@/components/dashboard/FinanceRevenueWidget';
import { FinanceOutstandingByAgeWidget } from '@/components/dashboard/FinanceOutstandingByAgeWidget';
import { FinanceOverdueInvoicesWidget } from '@/components/dashboard/FinanceOverdueInvoicesWidget';
import { FinancePaymentsToAssignWidget } from '@/components/dashboard/FinancePaymentsToAssignWidget';
import { DashboardSectionHeader } from '@/components/dashboard/DashboardSectionHeader';
import { FleetCombobox, type FleetSelection } from '@/components/fleet-combobox';
import { useFleetDashboard } from '@/hooks/use-fleet-dashboard';
import {
  DashboardCustomizeBar,
  DashboardCustomizeButton,
} from '@/components/dashboard/DashboardCustomizeBar';
import {
  LocationsByCityChart,
  type LocationsByCityData,
} from '@/components/charts/LocationsByCityChart';
import {
  EvsesByConnectorTypeChart,
  type EvsesByConnectorTypePoint,
} from '@/components/charts/EvsesByConnectorTypeChart';
import { PlugAndChargeChart, type PlugAndChargeData } from '@/components/charts/PlugAndChargeChart';
import { FreeVendChart, type FreeVendData } from '@/components/charts/FreeVendChart';
import { LocalControllerStatusChart } from '@/components/charts/LocalControllerStatusChart';
import { LocalControllerBudgetChart } from '@/components/charts/LocalControllerBudgetChart';
import { LocalControllerHeldMessagesChart } from '@/components/charts/LocalControllerHeldMessagesChart';
import {
  LOCAL_CONTROLLER_DASHBOARD_KEY,
  type LocalControllerDashboardData,
} from '@/components/charts/local-controller-dashboard-data';
import { SimStatesChart } from '@/components/charts/SimStatesChart';
import { SimDataLimitChart } from '@/components/charts/SimDataLimitChart';
import { SimDataUsageChart } from '@/components/charts/SimDataUsageChart';
import { SimAlertsChart } from '@/components/charts/SimAlertsChart';
import { SIM_DASHBOARD_KEY, type SimDashboardData } from '@/components/charts/sim-dashboard-data';
import { WorkerJobsByQueueChart } from '@/components/charts/WorkerJobsByQueueChart';
import { WorkerJobThroughputChart } from '@/components/charts/WorkerJobThroughputChart';
import { WorkerJobDurationChart } from '@/components/charts/WorkerJobDurationChart';
import { CronJobsCard } from '@/components/dashboard/CronJobsCard';
import { WorkerLogsFooter } from '@/components/dashboard/WorkerLogsFooter';
import {
  WORKER_DASHBOARD_KEY,
  WORKER_LOGS_PATH,
  type WorkerDashboardData,
} from '@/components/charts/worker-dashboard-data';
import { arrayMove } from '@dnd-kit/sortable';
import {
  dashboardWidget,
  defaultDashboardLayout,
  type DashboardLayout,
  type DashboardLayoutItem,
} from '@evtivity/lib/dashboard-layout';
import { useDayDeltaContext, type SnapshotData } from '@/hooks/use-day-delta-context';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import {
  formatCalendarDate,
  formatCents,
  formatNumber,
  formatNumberUpTo,
  formatPercentChange,
  uiLocale,
  formatPercentUpTo,
} from '@/lib/formatting';
import { notAcceptedText } from '@/lib/count-text';
import { formatUnitPrice } from '@evtivity/lib/currency';
import { StatCard, StatGrid, useAnimatedValue } from '@/components/dashboard/StatCard';
import { Label } from '@/components/ui/label';
import { useListPage } from '@/hooks/use-list-page';

interface DashboardStats {
  totalStations: number;
  onlineStations: number;
  onlinePercent: number;
  activeSessions: number;
  totalSessions: number;
  totalEnergyWh: number;
  faultedStations: number;
  /** Physical chargers: units of stations with units, 1 per station without. */
  chargingUnits?: number;
  /** A station of the user's sites has units: only then the Charging Units card shows. */
  hasStationUnits?: boolean;
  statusCounts: Record<string, number>;
  onboardingStatusCounts: Record<string, number>;
}

interface TrendDay extends SnapshotData {
  date: string;
}

type DashboardMode = 'live' | 'historical' | 'trend';

/** The default layout, which the Historical and Trend views always use. */
const DEFAULT_LAYOUT = defaultDashboardLayout();

/** The chart grid: one column on phones, two from lg; a full-width chart spans both. */
const CHART_GRID_CLASS = 'grid gap-4 grid-cols-1 lg:grid-cols-2';

/** One widget of the Live view: its name, whether the user may see it, and its content. */
interface DashboardWidgetView {
  name: string;
  visible: boolean;
  render: () => React.ReactNode;
}

interface EnergyPoint {
  date: string;
  energyWh: number;
}

interface SessionPoint {
  date: string;
  count: number;
}

interface StatusPoint {
  status: string;
  count: number;
}

interface UtilizationPoint {
  site: string;
  utilization: number;
}

interface PeakPoint {
  hour: number;
  dayOfWeek: number;
  count: number;
}

interface UptimeStats {
  uptimePercent: number | null;
  totalPorts: number;
  stationsBelowThreshold: number;
}

interface FinancialStats {
  totalRevenueCents: number;
  todayRevenueCents: number;
  totalNetRevenueCents: number;
  todayNetRevenueCents: number;
  totalTaxCents: number;
  todayTaxCents: number;
  avgRevenueCentsPerSession: number;
  totalTransactions: number;
  totalElectricityCostCents: number;
  dayElectricityCostCents: number;
  totalProfitCents: number;
  dayProfitCents: number;
  /** Account sessions whose fleet invoice is not paid yet (not revenue). */
  billedOnAccountCents?: number;
  billedOnAccountCount?: number;
  uncollectedCents?: number;
  uncollectedCount?: number;
  otherCurrencies?: { currency: string; sessionCount: number }[];
  currency: string;
}

interface RevenuePoint {
  date: string;
  revenueCents: number;
  sessionCount: number;
}

interface PaymentBreakdownPoint {
  status: string;
  count: number;
  totalCents: number;
}

interface OcppHealthStats {
  connectedStations: number;
  avgPingLatencyMs: number;
  maxPingLatencyMs: number;
  pingSuccessRate: number;
  totalPingsSent: number;
  totalPongsReceived: number;
  serverStartedAt: string | null;
  updatedAt: string | null;
  /** Running OCPP server processes; the stats above are their fleet totals. */
  instanceCount: number;
  instances?: Array<{ instanceId: string; connectedStations: number }>;
}

interface CarbonStats {
  totalCo2AvoidedKg: number;
  sessionCount: number;
  avgCo2AvoidedKgPerSession: number;
}

/** The uptime card covers the last 30 days, as its label says. */
const UPTIME_DAYS = 30;

function TrendStatCard({
  title,
  value,
  data,
  info,
  positiveIsGood = true,
}: {
  title: string;
  value: string | number;
  data: number[];
  info?: string;
  positiveIsGood?: boolean;
}): React.JSX.Element {
  const animated = useAnimatedValue(value);
  const first = data[data.length - 1]; // oldest
  const last = data[0]; // newest
  const delta =
    first != null && last != null && first !== 0
      ? Math.round(((last - first) / Math.abs(first)) * 1000) / 10
      : 0;

  const isPositive = delta > 0;
  const isNegative = delta < 0;
  const isGood = positiveIsGood ? isPositive : isNegative;
  const isBad = positiveIsGood ? isNegative : isPositive;

  return (
    <StatTile label={title} value={animated} info={info}>
      <Sparkline
        data={[...data].reverse()}
        strokeColor={
          isGood ? 'hsl(var(--success))' : isBad ? 'hsl(var(--destructive))' : 'hsl(var(--primary))'
        }
        fillColor={
          isGood
            ? 'hsl(var(--success) / 0.1)'
            : isBad
              ? 'hsl(var(--destructive) / 0.1)'
              : 'hsl(var(--primary) / 0.1)'
        }
      />
      {data.length >= 2 && (
        <div
          className={`text-xs font-medium ${
            isGood ? 'text-success' : isBad ? 'text-destructive' : 'text-muted-foreground'
          }`}
        >
          {formatPercentChange(delta, 1)}
        </div>
      )}
    </StatTile>
  );
}

function NoDataOverlay({
  message,
  children,
}: {
  message: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="relative">
      <div className="pointer-events-none select-none blur-xs opacity-50">{children}</div>
      <div className="absolute inset-0 flex items-center justify-center">
        <Card className="px-6 py-3 text-sm text-muted-foreground">{message}</Card>
      </div>
    </div>
  );
}

function ModeToggle({
  mode,
  onModeChange,
  range,
}: {
  mode: DashboardMode;
  onModeChange: (m: DashboardMode) => void;
  range: ReturnType<typeof useDateRange>;
}): React.JSX.Element {
  const { t } = useTranslation();
  const today = zonedDay(new Date(), range.timezone);
  // Bound the historical date picker to dates that actually have snapshots so
  // operators can't pick pre-history dates that would only render a "No Data"
  // overlay. The endpoint returns dates DESC, so [-1] is the oldest.
  const { data: availableDates } = useQuery({
    queryKey: ['dashboard', 'snapshots', 'available-dates'],
    queryFn: () => api.get<string[]>('/v1/dashboard/snapshots/available-dates'),
    staleTime: 5 * 60_000,
    enabled: mode === 'historical',
  });
  const oldestAvailable = availableDates?.[availableDates.length - 1] ?? '';

  const [pickerOpen, setPickerOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const windowRef = usePlacedBeside<HTMLDivElement>(
    mode === 'historical' && pickerOpen,
    containerRef,
    'end',
  );

  // Close the date-range dropdown when clicking outside the toggle.
  useEffect(() => {
    if (!pickerOpen) return;
    function onPointerDown(e: MouseEvent): void {
      if (containerRef.current != null && !containerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [pickerOpen]);

  return (
    <div ref={containerRef} className="relative inline-flex flex-wrap items-center gap-2">
      <SegmentedControl
        aria-label={t('dashboard.title')}
        value={mode}
        onValueChange={(m) => {
          onModeChange(m);
          // Entering historical opens the date range picker.
          setPickerOpen(m === 'historical');
        }}
        options={[
          {
            value: 'live',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone="success" ping />
                {t('dashboard.live')}
              </span>
            ),
          },
          { value: 'trend', label: t('dashboard.trend') },
          { value: 'historical', label: t('dashboard.historical') },
        ]}
      />
      {mode === 'historical' && (
        <DisclosureButton
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          controls="dashboard-historical-range"
          chevron="end"
          variant="outline"
          size="default"
        >
          {t('dashboard.dateRange')}
        </DisclosureButton>
      )}
      {mode === 'historical' && pickerOpen && (
        <div
          ref={windowRef}
          id="dashboard-historical-range"
          className="fixed z-20 w-[calc(100vw-2rem)] max-w-sm rounded-md border border-border bg-popover p-3 shadow-md animate-fade-in sm:w-auto sm:max-w-none"
        >
          <DateRangeControl
            days={range.days}
            timezone={range.timezone}
            from={range.customFrom}
            to={range.customTo}
            onPresetChange={range.handlePreset}
            onCustomChange={range.handleCustom}
            minDate={oldestAvailable || undefined}
            maxDate={today}
          />
        </div>
      )}
    </div>
  );
}

const REFETCH_INTERVAL = 60_000;

const MONEY_PLACEHOLDER = '-';

/** A snapshot money field: null for a user without payments:read. */
function money(value: number | null): number {
  return value ?? 0;
}

/**
 * The dashboard. Every user gets the same one; a row shows only to users
 * with the permission its data needs: the money row (revenue, tax, cost,
 * profit, payments) needs payments:read, which the API checks too.
 */
function DashboardBody({
  mode,
  editing,
  fromDate,
  toDate,
}: {
  mode: DashboardMode;
  /** The Live view is being customized. */
  editing: boolean;
  fromDate: string;
  toDate: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  // The OCPP server ping statistics cover every site: all-site users only.
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canSeeMoney = useHasPermission('payments:read');
  const canSeeSessions = useHasPermission('sessions:read');
  const canReadInvoices = useHasPermission('invoices:read');
  const canReadInsights = useHasPermission('aiInsights:read');
  // The site Layout tab reads with sites:read.
  const canReadSites = useHasPermission('sites:read');
  const canReadLoadManagement = useHasPermission('loadManagement:read');
  const canReadSecurityEvents = useHasPermission('securityEvents:read');
  const featureFlags = useFeatureFlags();
  // The site and company cards need dashboard:read: a fleet user (who never
  // holds it) gets only the fleet cards and charts.
  const operatorView = useHasPermission('dashboard:read');
  const isFleetUser = useIsFleetUser();
  const fleetView = useHasPermission('fleets:read') && featureFlags.flags.fleetEnabled;
  // The credit limit and the fleet invoices span every site.
  const fleetBilling = canSeeMoney && (isFleetUser || hasAllSiteAccess);
  // The fleet charts are the Fleet Manager's (fleet users) only, as the fleet cards.
  const fleetUserView = fleetView && isFleetUser;
  const [fleetPick, setFleetPick] = useState<FleetSelection | null>(null);
  const fleetRange = useDateRange();
  // A fleet user's fleet cards and charts share one picker and range.
  const fleetSummary = useFleetDashboard({
    enabled: fleetUserView && mode === 'live',
    fleetId: fleetPick?.id ?? null,
    dateQuery: fleetRange.dateQuery,
  });
  const timezone = useUserTimezone();
  const dashboardLayout = useDashboardLayout();
  // A chart the Live layout shows; the four new charts fetch only then.
  const isChartShown = (id: string): boolean =>
    mode === 'live' &&
    dashboardLayout.layout?.charts.some((c) => c.id === id && !c.hidden) === true;
  const showFinance = useShowFinance();
  // The finance cards and panels: the Live view only.
  const financeView = showFinance && mode === 'live';
  const chartsAvailable = useChartsAvailable();
  // View All opens the Billing tab of one fleet: the fleet a fleet user picked, or its only one.
  const assignedFleetIds = useAuth((s) => s.fleetIds);
  const invoicesFleetId =
    fleetPick?.id ?? (assignedFleetIds.length === 1 ? assignedFleetIds[0] : undefined);
  const fleetInvoicesTarget =
    invoicesFleetId != null
      ? `/fleets/${encodeURIComponent(invoicesFleetId)}?tab=billing&sub=invoices`
      : undefined;

  const energy = useDateRange();
  const sessions = useDateRange();
  const utilRange = useDateRange();
  const peak = useDateRange();
  const revenue = useDateRange();
  const pncRange = useDateRange();
  const freeVendRange = useDateRange();
  const lcRange = useDateRange();
  // The Local Controller charts: the controller routes' permission, while the switch is on.
  const canReadStations = useHasPermission('stations:read');
  const localControllerView =
    operatorView && canReadStations && featureFlags.flags.localControllerEnabled;
  const simUsageRange = useDateRange();
  const simAlertsRange = useDateRange();
  // The SIM charts: the SIM routes' permission, while a SIM provider is on.
  const canReadSims = useHasPermission('sims:read');
  const simView = operatorView && canReadSims && featureFlags.flags.simProviderEnabled;
  // The worker charts: the Worker Logs permission and access to every site, as that tab.
  const canReadLogs = useHasPermission('logs:read');
  const workerView = operatorView && canReadLogs && hasAllSiteAccess;

  const statsQuery = useQuery({
    queryKey: ['dashboard', 'stats'],
    queryFn: () => api.get<DashboardStats>('/v1/dashboard/stats'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const uptimeQuery = useQuery({
    queryKey: ['dashboard', 'uptime', UPTIME_DAYS],
    queryFn: () => api.get<UptimeStats>(`/v1/dashboard/uptime?days=${String(UPTIME_DAYS)}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const energyHistory = useQuery({
    queryKey: ['dashboard', 'energy-history', energy.dateQuery],
    queryFn: () => api.get<EnergyPoint[]>(`/v1/dashboard/energy-history?${energy.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const sessionHistory = useQuery({
    queryKey: ['dashboard', 'session-history', sessions.dateQuery],
    queryFn: () => api.get<SessionPoint[]>(`/v1/dashboard/session-history?${sessions.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const stationStatus = useQuery({
    queryKey: ['dashboard', 'station-status'],
    queryFn: () => api.get<StatusPoint[]>('/v1/dashboard/station-status'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const utilization = useQuery({
    queryKey: ['dashboard', 'utilization', utilRange.dateQuery],
    queryFn: () => api.get<UtilizationPoint[]>(`/v1/dashboard/utilization?${utilRange.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const peakUsage = useQuery({
    queryKey: ['dashboard', 'peak-usage', peak.dateQuery],
    queryFn: () => api.get<PeakPoint[]>(`/v1/dashboard/peak-usage?${peak.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const financialStats = useQuery({
    queryKey: ['dashboard', 'financial-stats'],
    queryFn: () => api.get<FinancialStats>('/v1/dashboard/financial-stats'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && canSeeMoney,
  });

  const revenueHistory = useQuery({
    queryKey: ['dashboard', 'revenue-history', revenue.dateQuery],
    queryFn: () => api.get<RevenuePoint[]>(`/v1/dashboard/revenue-history?${revenue.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && canSeeMoney,
  });

  const paymentBreakdown = useQuery({
    queryKey: ['dashboard', 'payment-breakdown'],
    queryFn: () => api.get<PaymentBreakdownPoint[]>('/v1/dashboard/payment-breakdown'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && canSeeMoney,
  });

  const ocppHealth = useQuery({
    queryKey: ['dashboard', 'ocpp-health'],
    queryFn: () => api.get<OcppHealthStats>('/v1/dashboard/ocpp-health'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const carbonStats = useQuery({
    queryKey: ['dashboard', 'carbon-stats'],
    queryFn: () => api.get<CarbonStats>('/v1/dashboard/carbon-stats'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView,
  });

  const locationsByCity = useQuery({
    queryKey: ['dashboard', 'locations-by-city'],
    queryFn: () => api.get<LocationsByCityData>('/v1/dashboard/locations-by-city'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && isChartShown('chart.locationsByCity'),
  });

  const evsesByConnectorType = useQuery({
    queryKey: ['dashboard', 'evses-by-connector-type'],
    queryFn: () => api.get<EvsesByConnectorTypePoint[]>('/v1/dashboard/evses-by-connector-type'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && isChartShown('chart.evsesByConnectorType'),
  });

  const plugAndCharge = useQuery({
    queryKey: ['dashboard', 'plug-and-charge', pncRange.dateQuery],
    queryFn: () =>
      api.get<PlugAndChargeData>(`/v1/dashboard/plug-and-charge?${pncRange.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && isChartShown('chart.plugAndCharge'),
  });

  const freeVend = useQuery({
    queryKey: ['dashboard', 'free-vend', freeVendRange.dateQuery],
    queryFn: () => api.get<FreeVendData>(`/v1/dashboard/free-vend?${freeVendRange.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: operatorView && isChartShown('chart.freeVend'),
  });

  // The status and budget charts show the state now; the held messages chart its period.
  const localControllerNow = useQuery({
    queryKey: [...LOCAL_CONTROLLER_DASHBOARD_KEY, 'now'],
    queryFn: () => api.get<LocalControllerDashboardData>('/v1/local-controllers/dashboard'),
    refetchInterval: REFETCH_INTERVAL,
    enabled:
      localControllerView &&
      (isChartShown('chart.localControllerStatus') || isChartShown('chart.localControllerBudget')),
  });

  const localControllerPeriod = useQuery({
    queryKey: [...LOCAL_CONTROLLER_DASHBOARD_KEY, lcRange.dateQuery],
    queryFn: () =>
      api.get<LocalControllerDashboardData>(`/v1/local-controllers/dashboard?${lcRange.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: localControllerView && isChartShown('chart.localControllerHeldMessages'),
  });

  // The states and data limit charts show the state now; the usage and alerts charts their period.
  const simNow = useQuery({
    queryKey: [...SIM_DASHBOARD_KEY, 'now'],
    queryFn: () => api.get<SimDashboardData>('/v1/sims/dashboard?parts=states,limit'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: simView && (isChartShown('chart.simStates') || isChartShown('chart.simDataLimit')),
  });

  const simUsage = useQuery({
    queryKey: [...SIM_DASHBOARD_KEY, 'usage', simUsageRange.dateQuery],
    queryFn: () =>
      api.get<SimDashboardData>(`/v1/sims/dashboard?parts=usage&${simUsageRange.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: simView && isChartShown('chart.simDataUsage'),
  });

  const simAlerts = useQuery({
    queryKey: [...SIM_DASHBOARD_KEY, 'alerts', simAlertsRange.dateQuery],
    queryFn: () =>
      api.get<SimDashboardData>(`/v1/sims/dashboard?parts=alerts&${simAlertsRange.dateQuery}`),
    refetchInterval: REFETCH_INTERVAL,
    enabled: simView && isChartShown('chart.simAlerts'),
  });

  // The queue and duration charts share one read, the throughput chart its own; the cron
  // table reads its own page (CronJobsCard).
  const workerQueues = useQuery({
    queryKey: [...WORKER_DASHBOARD_KEY, 'queues'],
    queryFn: () => api.get<WorkerDashboardData>('/v1/worker-logs/dashboard?parts=queues'),
    refetchInterval: REFETCH_INTERVAL,
    enabled:
      workerView &&
      (isChartShown('chart.workerJobsByQueue') || isChartShown('chart.workerJobDuration')),
  });

  const workerHours = useQuery({
    queryKey: [...WORKER_DASHBOARD_KEY, 'hours'],
    queryFn: () => api.get<WorkerDashboardData>('/v1/worker-logs/dashboard?parts=hours'),
    refetchInterval: REFETCH_INTERVAL,
    enabled: workerView && isChartShown('chart.workerJobThroughput'),
  });

  const {
    page: activeSessionsPage,
    setPage: setActiveSessionsPage,
    pageSize: activeSessionsPageSize,
    pageCount: activeSessionsPageCount,
  } = useListPage();
  const activeSessionsSort = useListSort<SessionSortKey>(
    ALL_SESSIONS_SORT_KEYS,
    sessionSortTexts(t),
  );
  // A new sort starts again at page 1.
  const activeSessionsTableSort: ListSort<SessionSortKey> = {
    ...activeSessionsSort,
    toggle: (key) => {
      setActiveSessionsPage(1);
      activeSessionsSort.toggle(key);
    },
  };
  const activeSessions = useQuery({
    queryKey: [
      'sessions',
      'active',
      activeSessionsPage,
      activeSessionsPageSize,
      activeSessionsSort.params,
    ],
    queryFn: () =>
      api.get<{ data: Session[]; total: number }>(
        `/v1/sessions?${new URLSearchParams({
          page: String(activeSessionsPage),
          limit: String(activeSessionsPageSize),
          status: 'active',
          ...activeSessionsSort.params,
        }).toString()}`,
      ),
    refetchInterval: 30_000,
    enabled: operatorView && canSeeSessions,
    // Keeps the current rows on screen while the next page loads.
    placeholderData: (previous) => previous,
  });
  const activeSessionsTotalPages = activeSessionsPageCount(activeSessions.data?.total ?? 0);
  // Sessions end while the card is open: step back when the page runs past the end.
  useEffect(() => {
    if (activeSessionsPage > activeSessionsTotalPages) {
      setActiveSessionsPage(activeSessionsTotalPages);
    }
  }, [activeSessionsPage, activeSessionsTotalPages, setActiveSessionsPage]);

  const { yd, db, dayDelta, deltaLabel } = useDayDeltaContext(operatorView);

  const isRange = fromDate !== toDate;
  const snapshotUrl = isRange
    ? `/v1/dashboard/snapshots?date=${fromDate}&to=${toDate}`
    : `/v1/dashboard/snapshots?date=${fromDate}`;

  const snapshot = useQuery({
    queryKey: ['dashboard', 'snapshots', fromDate, toDate],
    queryFn: () => api.get<SnapshotData>(snapshotUrl),
    enabled: operatorView && mode === 'historical' && fromDate !== '',
  });

  const trendQuery = useQuery({
    queryKey: ['dashboard', 'snapshots', 'trend'],
    queryFn: () => api.get<{ days: TrendDay[] }>('/v1/dashboard/snapshots/trend'),
    enabled: operatorView && mode === 'trend',
  });

  // Snapshot, trend, and revenue-history responses carry no currency, so they use the company one.
  const liveCurrency = financialStats.data?.currency;
  const company = useCompanyCurrency();
  const companyCurrency = company.currency;
  const formatMoney = (cents: number, currency: string | undefined): string =>
    currency != null ? formatCents(cents, currency) : MONEY_PLACEHOLDER;

  const formatCo2 = (kg: number): string =>
    kg >= 1000 ? `${formatNumber(kg / 1000, 1)}\u00a0t` : `${formatNumber(kg, 1)}\u00a0kg`;

  function dateControl(range: ReturnType<typeof useDateRange>): React.JSX.Element {
    return (
      <DateRangeControl
        days={range.days}
        timezone={range.timezone}
        from={range.customFrom}
        to={range.customTo}
        maxRangeDays={CHART_MAX_RANGE_DAYS}
        onPresetChange={range.handlePreset}
        onCustomChange={range.handleCustom}
      />
    );
  }

  // MWh from 10,000 kWh: "19,787.4 kWh" does not fit a stat card two across at 375 px.
  const formatEnergy = (wh: number): string =>
    wh >= 10_000_000
      ? `${formatNumber(wh / 1_000_000, 1)}\u00a0MWh`
      : `${formatNumber(wh / 1000, 1)}\u00a0kWh`;

  const stats = statsQuery.data;
  const statsState = queryState(statsQuery);
  const uptimeState = queryState(uptimeQuery);
  const ocppState = queryState(ocppHealth);
  const carbonState = queryState(carbonStats);
  // Money cards wait for the stats and for the company currency they are shown in.
  const financialState: QueryState = {
    isLoading: financialStats.isLoading,
    isError: financialStats.isLoadingError,
    onRetry: () => {
      void financialStats.refetch();
    },
  };
  const uptime = uptimeQuery.data;
  const fin = financialStats.data;

  // Pending and blocked stations are not in the counts; a note names them.
  const stationsNote = notAcceptedText(
    t,
    stats?.onboardingStatusCounts['pending'] ?? 0,
    stats?.onboardingStatusCounts['blocked'] ?? 0,
  );

  /** The fleet picker and date range the fleet cards and charts share. */
  function fleetControls(): React.JSX.Element {
    return (
      <DashboardSectionHeader
        headingId="fleet-heading"
        title={t('dashboard.fleet.title')}
        actions={
          <>
            <div className="w-full sm:w-72">
              <Label htmlFor="dashboard-fleet" className="sr-only">
                {t('dashboard.fleet.picker')}
              </Label>
              <FleetCombobox id="dashboard-fleet" value={fleetPick} onSelect={setFleetPick} />
            </div>
            {dateControl(fleetRange)}
          </>
        }
      />
    );
  }

  function renderFleetStatCards(): React.JSX.Element {
    const summary = fleetSummary.data;
    const fleetState = queryState(fleetSummary);
    const credit = summary?.creditLimit;
    const energyWh = summary?.energyWh ?? 0;
    // One line under every card, so the row ends level whichever card carries the credit line.
    const cardNote = (text: string): React.JSX.Element => (
      <span className="block wrap-anywhere">{text}</span>
    );
    const period = t('dashboard.fleet.period', {
      from: formatCalendarDate(fleetRange.effectiveFrom),
      to: formatCalendarDate(fleetRange.effectiveTo),
    });
    const costPerKwh =
      summary?.currency != null && energyWh > 0
        ? t('dashboard.fleet.costPerKwh', {
            price: formatUnitPrice(
              (summary.costCents ?? 0) / 100 / (energyWh / 1000),
              summary.currency,
              uiLocale(),
            ),
          })
        : t('dashboard.fleet.costPerKwhNone');
    const creditNote =
      credit == null
        ? t('dashboard.fleet.noCreditLimit')
        : t(
            fleetPick == null ? 'dashboard.fleet.creditUsedFleet' : 'dashboard.fleet.creditUsedOf',
            {
              fleet: credit.fleetName,
              used: formatMoney(credit.exposureCents, summary?.currency),
              limit: formatMoney(credit.limitCents, summary?.currency),
            },
          );
    return (
      <section
        className="space-y-4"
        data-testid="dashboard-fleet-cards"
        aria-labelledby="fleet-heading"
      >
        {fleetControls()}
        <StatGrid>
          <StatCard
            title={t('dashboard.fleet.sessions')}
            value={summary?.sessionCount ?? 0}
            info={t('dashboard.fleet.sessionsInfo')}
            state={fleetState}
            extra={cardNote(period)}
          />
          <StatCard
            title={t('dashboard.fleet.energy')}
            value={formatEnergy(summary?.energyWh ?? 0)}
            info={t('dashboard.fleet.energyInfo')}
            state={fleetState}
            extra={cardNote(period)}
          />
          {canSeeMoney && (
            <StatCard
              title={t('dashboard.fleet.cost')}
              value={formatMoney(summary?.costCents ?? 0, summary?.currency)}
              info={t('dashboard.fleet.costInfo')}
              state={fleetState}
              extra={cardNote(costPerKwh)}
            />
          )}
          {fleetBilling && (
            <StatCard
              title={t('dashboard.fleet.creditUsed')}
              value={credit == null ? t('common.na') : formatPercentUpTo(credit.usedPercent, 1)}
              info={t('dashboard.fleet.creditUsedInfo')}
              state={fleetState}
              extra={cardNote(creditNote)}
            />
          )}
        </StatGrid>
      </section>
    );
  }

  function renderLiveStatCards(): React.JSX.Element {
    const revenueGrid = (
      <StatGrid>
        <StatCard
          title={t('dashboard.totalRevenue')}
          value={formatMoney(fin?.totalRevenueCents ?? 0, liveCurrency)}
          info={t('dashboard.info.totalRevenue')}
          dayDelta={dayDelta(yd?.totalRevenueCents, db?.totalRevenueCents)}
          deltaLabel={deltaLabel}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.todayRevenue')}
          value={formatMoney(fin?.todayRevenueCents ?? 0, liveCurrency)}
          info={t('dashboard.info.todayRevenue')}
          dayDelta={dayDelta(yd?.dayRevenueCents, db?.dayRevenueCents)}
          deltaLabel={deltaLabel}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.revenuePerSession')}
          value={formatMoney(fin?.avgRevenueCentsPerSession ?? 0, liveCurrency)}
          info={t('dashboard.info.revenuePerSession')}
          dayDelta={dayDelta(yd?.avgRevenueCentsPerSession, db?.avgRevenueCentsPerSession)}
          deltaLabel={deltaLabel}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.totalTransactions')}
          value={fin?.totalTransactions ?? 0}
          info={t('dashboard.info.totalTransactions')}
          dayDelta={dayDelta(yd?.totalTransactions, db?.totalTransactions)}
          deltaLabel={deltaLabel}
          state={financialState}
        />
      </StatGrid>
    );

    const taxGrid = (
      <StatGrid>
        <StatCard
          title={t('dashboard.netRevenue')}
          value={formatMoney(fin?.totalNetRevenueCents ?? 0, liveCurrency)}
          info={t('dashboard.info.netRevenue')}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.todayNetRevenue')}
          value={formatMoney(fin?.todayNetRevenueCents ?? 0, liveCurrency)}
          info={t('dashboard.info.todayNetRevenue')}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.taxCollected')}
          value={formatMoney(fin?.totalTaxCents ?? 0, liveCurrency)}
          info={t('dashboard.info.taxCollected')}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.todayTaxCollected')}
          value={formatMoney(fin?.todayTaxCents ?? 0, liveCurrency)}
          info={t('dashboard.info.todayTaxCollected')}
          state={financialState}
        />
      </StatGrid>
    );

    const costGrid = (
      <StatGrid>
        <StatCard
          title={t('dashboard.electricityCost')}
          value={formatMoney(fin?.totalElectricityCostCents ?? 0, liveCurrency)}
          info={t('dashboard.info.electricityCost')}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.dayElectricityCost')}
          value={formatMoney(fin?.dayElectricityCostCents ?? 0, liveCurrency)}
          info={t('dashboard.info.dayElectricityCost')}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.profit')}
          value={formatMoney(fin?.totalProfitCents ?? 0, liveCurrency)}
          info={t('dashboard.info.profit')}
          state={financialState}
        />
        <StatCard
          title={t('dashboard.dayProfit')}
          value={formatMoney(fin?.dayProfitCents ?? 0, liveCurrency)}
          info={t('dashboard.info.dayProfit')}
          state={financialState}
        />
      </StatGrid>
    );

    // Charge on account: shown only when account sessions are waiting for
    // their fleet invoice to be paid.
    const billedOnAccountCount = fin?.billedOnAccountCount ?? 0;
    const accountGrid = (
      <StatGrid>
        <StatCard
          title={t('dashboard.billedOnAccount')}
          value={formatMoney(fin?.billedOnAccountCents ?? 0, liveCurrency)}
          info={t('dashboard.info.billedOnAccount')}
        />
        <StatCard
          title={t('dashboard.billedOnAccountSessions')}
          value={billedOnAccountCount}
          info={t('dashboard.info.billedOnAccountSessions')}
        />
      </StatGrid>
    );

    // Sessions nobody can be billed for: shown only while there are some.
    const uncollectedCount = fin?.uncollectedCount ?? 0;
    const uncollectedGrid = (
      <StatGrid>
        <StatCard
          title={t('dashboard.uncollected')}
          value={formatMoney(fin?.uncollectedCents ?? 0, liveCurrency)}
          info={t('dashboard.info.uncollected')}
          linkTo={canSeeSessions ? '/sessions?status=uncollected' : undefined}
          linkLabel={t('dashboard.uncollectedLink')}
        />
        <StatCard
          title={t('dashboard.uncollectedSessions')}
          value={uncollectedCount}
          info={t('dashboard.info.uncollectedSessions')}
          linkTo={canSeeSessions ? '/sessions?status=uncollected' : undefined}
          linkLabel={t('dashboard.uncollectedLink')}
        />
      </StatGrid>
    );

    const totalStationsCard = (
      <StatCard
        title={t('dashboard.totalStations')}
        value={stats?.totalStations ?? 0}
        info={t('dashboard.info.totalStations')}
        dayDelta={dayDelta(yd?.totalStations, db?.totalStations)}
        deltaLabel={deltaLabel}
        state={statsState}
        extra={stationsNote}
      />
    );
    // Physical chargers (a station's units, or the station itself without
    // units): computed live, so it has no day-over-day arrow.
    const chargingUnitsCard = (
      <StatCard
        title={t('dashboard.chargingUnits')}
        value={stats?.chargingUnits ?? 0}
        info={t('dashboard.info.chargingUnits')}
        state={statsState}
      />
    );
    const totalPortsCard = (
      <StatCard
        title={t('dashboard.totalPorts')}
        value={uptime?.totalPorts ?? 0}
        info={t('dashboard.info.totalPorts')}
        dayDelta={dayDelta(yd?.totalPorts, db?.totalPorts)}
        deltaLabel={deltaLabel}
        state={uptimeState}
      />
    );
    const onlineCard = (
      <StatCard
        title={t('dashboard.online')}
        value={formatPercentUpTo(stats?.onlinePercent ?? 0, 1)}
        info={t('dashboard.info.online')}
        dayDelta={dayDelta(yd?.onlinePercent, db?.onlinePercent)}
        deltaLabel={deltaLabel}
        state={statsState}
      />
    );
    const uptimeCard = (
      <StatCard
        title={t('dashboard.uptime')}
        value={
          uptime?.uptimePercent == null || uptime.totalPorts === 0
            ? t('common.na')
            : formatPercentUpTo(uptime.uptimePercent, 2)
        }
        info={t('dashboard.info.uptime')}
        dayDelta={dayDelta(yd?.uptimePercent, db?.uptimePercent)}
        deltaLabel={deltaLabel}
        state={uptimeState}
      />
    );
    const activeSessionsCard = (
      <StatCard
        title={t('dashboard.activeSessions')}
        value={stats?.activeSessions ?? 0}
        info={t('dashboard.info.activeSessions')}
        dayDelta={dayDelta(yd?.activeSessions, db?.activeSessions)}
        deltaLabel={deltaLabel}
        state={statsState}
      />
    );
    const faultsCard = (
      <StatCard
        title={t('dashboard.faults')}
        value={stats?.faultedStations ?? 0}
        info={t('dashboard.info.faults')}
        positiveIsGood={false}
        state={statsState}
        linkTo={canReadStations ? '/stations?status=faulted&onboardingStatus=accepted' : undefined}
        linkLabel={t('dashboard.showFaultedStations')}
      />
    );
    const co2Card = (
      <StatCard
        title={t('dashboard.co2Avoided')}
        value={formatCo2(carbonStats.data?.totalCo2AvoidedKg ?? 0)}
        info={t('dashboard.co2AvoidedTooltip')}
        state={carbonState}
        tone="success"
      />
    );
    const energyCard = (
      <StatCard
        title={t('dashboard.energyDelivered')}
        value={formatEnergy(stats?.totalEnergyWh ?? 0)}
        info={t('dashboard.info.energyDelivered')}
        dayDelta={dayDelta(yd?.totalEnergyWh, db?.totalEnergyWh)}
        deltaLabel={deltaLabel}
        state={statsState}
      />
    );
    const totalSessionsCard = (
      <StatCard
        title={t('dashboard.totalSessions')}
        value={stats?.totalSessions ?? 0}
        info={t('dashboard.info.totalSessions')}
        dayDelta={dayDelta(yd?.totalSessions, db?.totalSessions)}
        deltaLabel={deltaLabel}
        state={statsState}
      />
    );
    const ocppCard = (
      <StatCard
        title={t('dashboard.ocppConnections')}
        value={ocppHealth.data?.connectedStations ?? 0}
        info={t('dashboard.info.ocppConnections')}
        dayDelta={dayDelta(yd?.connectedStations, db?.connectedStations)}
        deltaLabel={deltaLabel}
        state={ocppState}
        extra={
          (ocppHealth.data?.instanceCount ?? 0) > 1 ? (
            <Tooltip
              content={
                <span className="whitespace-pre-line">
                  {ocppHealth.data?.instances
                    ?.map((i) => `${i.instanceId}: ${String(i.connectedStations)}`)
                    .join('\n')}
                </span>
              }
            >
              {t('dashboard.ocppServers', { count: ocppHealth.data?.instanceCount ?? 0 })}
            </Tooltip>
          ) : undefined
        }
      />
    );

    const pingLatencyCard = (
      <StatCard
        title={t('dashboard.pingLatency')}
        value={`${formatNumberUpTo(ocppHealth.data?.avgPingLatencyMs ?? 0, 2)}\u00a0ms`}
        info={t('dashboard.info.pingLatency')}
        positiveIsGood={false}
        dayDelta={dayDelta(yd?.avgPingLatencyMs, db?.avgPingLatencyMs)}
        deltaLabel={deltaLabel}
        state={ocppState}
      />
    );
    const pingSuccessCard = (
      <StatCard
        title={t('dashboard.pingSuccessRate')}
        value={formatPercentUpTo(ocppHealth.data?.pingSuccessRate ?? 0, 1)}
        info={t('dashboard.info.pingSuccessRate')}
        dayDelta={dayDelta(yd?.pingSuccessRate, db?.pingSuccessRate)}
        deltaLabel={deltaLabel}
        state={ocppState}
      />
    );

    // Two health rows, then the money row. The
    // station network: the counts (stations, their physical chargers, their
    // ports), their state and what charges now; Charging Units shows only while
    // a station of the user's sites has units (7 or 6 cards).
    // Then charging totals and OCPP connectivity; the ping cards cover every
    // site, so a site-restricted user's row holds four (6 or 4 cards).
    const healthRows = (
      <>
        <StatGrid>
          {totalStationsCard}
          {stats?.hasStationUnits === true && chargingUnitsCard}
          {totalPortsCard}
          {onlineCard}
          {uptimeCard}
          {faultsCard}
          {activeSessionsCard}
        </StatGrid>

        <StatGrid>
          {totalSessionsCard}
          {energyCard}
          {co2Card}
          {ocppCard}
          {hasAllSiteAccess && (
            <>
              {pingLatencyCard}
              {pingSuccessCard}
            </>
          )}
        </StatGrid>
      </>
    );

    return (
      <>
        {operatorView && healthRows}

        {fleetUserView && renderFleetStatCards()}

        {operatorView && canSeeMoney && (
          <ScrollSnapRow
            items={[
              { id: 'revenue', content: revenueGrid },
              { id: 'tax', content: taxGrid },
              { id: 'cost', content: costGrid },
              ...(billedOnAccountCount > 0 ? [{ id: 'account', content: accountGrid }] : []),
              ...(uncollectedCount > 0 ? [{ id: 'uncollected', content: uncollectedGrid }] : []),
            ]}
            gap="gap-4"
          />
        )}
        {operatorView && canSeeMoney && (fin?.otherCurrencies ?? []).length > 0 && (
          <p className="text-sm text-muted-foreground" data-testid="dashboard-other-currencies">
            {t('dashboard.otherCurrencies', {
              currency: liveCurrency,
              list: (fin?.otherCurrencies ?? [])
                .map((other) =>
                  t('dashboard.otherCurrencySessions', {
                    currency: other.currency,
                    count: other.sessionCount,
                  }),
                )
                .join(', '),
            })}
          </p>
        )}
      </>
    );
  }

  /** The layout to render: the user's in the Live view, the default in the others. */
  const layout: DashboardLayout | null = mode === 'live' ? dashboardLayout.layout : DEFAULT_LAYOUT;

  function moveChart(activeId: string, overId: string): void {
    if (dashboardLayout.layout == null) return;
    const items = dashboardLayout.layout.charts;
    const from = items.findIndex((i) => i.id === activeId);
    const to = items.findIndex((i) => i.id === overId);
    if (from === -1 || to === -1) return;
    dashboardLayout.save({ ...dashboardLayout.layout, charts: arrayMove(items, from, to) });
  }

  /** The user's Site Layout item (its site), in every mode. */
  const siteLayoutItem = dashboardLayout.layout?.charts.find(
    (c) => c.id === 'chart.siteLayout3d',
  ) as (DashboardLayoutItem & { siteUnavailable?: boolean }) | undefined;

  function setLayoutSite(siteId: string): void {
    const current = dashboardLayout.layout;
    if (current == null) return;
    dashboardLayout.save({
      ...current,
      charts: current.charts.map((i) =>
        i.id === 'chart.siteLayout3d' ? { id: i.id, hidden: i.hidden, siteId } : i,
      ),
    });
  }

  function hideChart(id: string): void {
    const current = dashboardLayout.layout;
    if (current == null) return;
    dashboardLayout.save({
      ...current,
      charts: current.charts.map((i) => (i.id === id ? { ...i, hidden: true } : i)),
    });
  }

  /**
   * Shows a hidden panel first, right under the Customize bar, so the user sees
   * it at once instead of finding it at the end of the page.
   */
  function showChart(id: string): void {
    const current = dashboardLayout.layout;
    if (current == null) return;
    const item = current.charts.find((i) => i.id === id);
    if (item == null) return;
    dashboardLayout.save({
      ...current,
      charts: [{ ...item, hidden: false }, ...current.charts.filter((i) => i.id !== id)],
    });
  }

  /** The panels: the shown ones in layout order, sortable while editing. */
  function renderCharts(
    items: DashboardLayoutItem[],
    widgets: Record<string, DashboardWidgetView>,
    editable: boolean,
  ): React.JSX.Element {
    const shown = items.filter((i) => !i.hidden && widgets[i.id]?.visible === true);
    const names = Object.fromEntries(shown.map((i) => [i.id, widgets[i.id]?.name ?? i.id]));
    // Move Up and Move Down (phones) take the place of the shown neighbour.
    const moveTo = (id: string, index: number): (() => void) | undefined => {
      const other = shown[index];
      return other == null
        ? undefined
        : () => {
            moveChart(id, other.id);
          };
    };
    return (
      <SortableZone
        ids={shown.map((i) => i.id)}
        names={names}
        editing={editable}
        onMove={moveChart}
      >
        <div className={CHART_GRID_CLASS} data-testid="dashboard-charts">
          {shown.map((item, index) => (
            <SortableWidget
              key={item.id}
              id={item.id}
              name={names[item.id] ?? item.id}
              editing={editable}
              className={dashboardWidget(item.id)?.span === 'full' ? 'lg:col-span-2' : undefined}
              onHide={hideChart}
              onMoveUp={moveTo(item.id, index - 1)}
              onMoveDown={moveTo(item.id, index + 1)}
            >
              {widgets[item.id]?.render()}
            </SortableWidget>
          ))}
        </div>
      </SortableZone>
    );
  }

  function noSnapshotMessage(
    isLoading: boolean,
    isError: boolean,
    onRetry: () => void,
    empty: string,
  ) {
    if (isLoading) return <LoadingLogo size="inline" />;
    if (isError) return <ErrorState onRetry={onRetry} />;
    return empty;
  }

  function renderHistoricalStatCards(): React.JSX.Element {
    const s = snapshot.data;
    const hasData = !snapshot.isLoading && fromDate !== '' && s != null && s.hasData;

    if (!hasData) {
      const msg =
        fromDate === ''
          ? t('dashboard.selectDate')
          : noSnapshotMessage(
              snapshot.isLoading,
              snapshot.isLoadingError,
              () => {
                void snapshot.refetch();
              },
              t('dashboard.noSnapshotData'),
            );
      return <NoDataOverlay message={msg}>{renderLiveStatCards()}</NoDataOverlay>;
    }

    const d = isRange
      ? {
          date: t('dashboard.dateSpan', {
            from: formatCalendarDate(fromDate, { dateStyle: 'medium' }),
            to: formatCalendarDate(toDate, { dateStyle: 'medium' }),
          }),
        }
      : { date: formatCalendarDate(fromDate, { dateStyle: 'medium' }) };

    return (
      <>
        <StatGrid>
          <StatCard
            title={t('dashboard.totalStations')}
            value={s.totalStations}
            info={t('dashboard.historicalInfo.totalStations', d)}
          />
          <StatCard
            title={t('dashboard.online')}
            value={formatPercentUpTo(s.onlinePercent, 1)}
            info={t('dashboard.historicalInfo.online', d)}
          />
          <StatCard
            title={t('dashboard.uptime')}
            value={s.uptimePercent == null ? t('common.na') : formatPercentUpTo(s.uptimePercent, 2)}
            info={t('dashboard.historicalInfo.uptime', d)}
          />
          <StatCard
            title={t('dashboard.activeSessions')}
            value={s.activeSessions}
            info={t('dashboard.historicalInfo.activeSessions', d)}
          />
        </StatGrid>

        {/* As the Live rows: the stations, then charging activity, then money. */}
        <StatGrid>
          <StatCard
            title={t('dashboard.totalSessions')}
            value={s.totalSessions}
            info={t('dashboard.historicalInfo.totalSessions', d)}
          />
          <StatCard
            title={t('dashboard.daySessions')}
            value={s.daySessions}
            info={t('dashboard.historicalInfo.daySessions', d)}
          />
          <StatCard
            title={t('dashboard.dayEnergy')}
            value={formatEnergy(s.dayEnergyWh)}
            info={t('dashboard.historicalInfo.dayEnergy', d)}
          />
        </StatGrid>

        {canSeeMoney && (
          <StatGrid>
            <StatCard
              title={t('dashboard.totalRevenue')}
              value={formatMoney(money(s.totalRevenueCents), companyCurrency)}
              info={t('dashboard.historicalInfo.totalRevenue', d)}
            />
            <StatCard
              title={t('dashboard.dayRevenue')}
              value={formatMoney(money(s.dayRevenueCents), companyCurrency)}
              info={t('dashboard.historicalInfo.dayRevenue', d)}
            />
            <StatCard
              title={t('dashboard.revenuePerSession')}
              value={formatMoney(money(s.avgRevenueCentsPerSession), companyCurrency)}
              info={t('dashboard.historicalInfo.revenuePerSession', d)}
            />
            <StatCard
              title={t('dashboard.totalTransactions')}
              value={money(s.totalTransactions)}
              info={t('dashboard.historicalInfo.totalTransactions', d)}
            />
            <StatCard
              title={t('dashboard.dayTransactions')}
              value={money(s.dayTransactions)}
              info={t('dashboard.historicalInfo.dayTransactions', d)}
            />
          </StatGrid>
        )}
      </>
    );
  }

  function renderTrendStatCards(): React.JSX.Element {
    const days = trendQuery.data?.days ?? [];
    const latest = days[0];

    if (trendQuery.isLoading || trendQuery.isLoadingError || days.length < 2 || latest == null) {
      const msg = noSnapshotMessage(
        trendQuery.isLoading,
        trendQuery.isLoadingError,
        () => {
          void trendQuery.refetch();
        },
        t('dashboard.notEnoughData'),
      );
      return <NoDataOverlay message={msg}>{renderLiveStatCards()}</NoDataOverlay>;
    }

    type NumericSnapshotKey = Exclude<keyof SnapshotData, 'hasData'>;
    const pluck = (key: NumericSnapshotKey): number[] => days.map((d) => d[key] ?? 0);
    const mean = (vals: number[]): number => vals.reduce((a, b) => a + b, 0) / vals.length;
    const avg = (key: NumericSnapshotKey): number => mean(pluck(key));
    // A day without a recorded status has no uptime, never 0.
    const uptimes = days.flatMap((d) => d.uptimePercent ?? []);
    const oldest = days[days.length - 1];
    const newest = days[0];
    const tr = {
      from: oldest != null ? formatCalendarDate(oldest.date) : '',
      to: newest != null ? formatCalendarDate(newest.date) : '',
    };

    // As the Live rows: the stations, then charging activity, then money.
    return (
      <StatGrid>
        <TrendStatCard
          title={t('dashboard.totalStations')}
          value={Math.round(avg('totalStations'))}
          data={pluck('totalStations')}
          info={t('dashboard.trendInfo.totalStations', tr)}
        />
        <TrendStatCard
          title={t('dashboard.online')}
          value={formatPercentUpTo(avg('onlinePercent'), 1)}
          data={pluck('onlinePercent')}
          info={t('dashboard.trendInfo.online', tr)}
        />
        <TrendStatCard
          title={t('dashboard.uptime')}
          value={uptimes.length === 0 ? t('common.na') : formatPercentUpTo(mean(uptimes), 1)}
          data={uptimes}
          info={t('dashboard.trendInfo.uptime', tr)}
        />
        <TrendStatCard
          title={t('dashboard.totalSessions')}
          value={Math.round(avg('totalSessions'))}
          data={pluck('totalSessions')}
          info={t('dashboard.trendInfo.totalSessions', tr)}
        />
        <TrendStatCard
          title={t('dashboard.daySessions')}
          value={Math.round(avg('daySessions'))}
          data={pluck('daySessions')}
          info={t('dashboard.trendInfo.daySessions', tr)}
        />
        <TrendStatCard
          title={t('dashboard.dayEnergy')}
          value={formatEnergy(Math.round(avg('dayEnergyWh')))}
          data={pluck('dayEnergyWh')}
          info={t('dashboard.trendInfo.dayEnergy', tr)}
        />
        {canSeeMoney && (
          <TrendStatCard
            title={t('dashboard.dayRevenue')}
            value={formatMoney(Math.round(avg('dayRevenueCents')), companyCurrency)}
            data={pluck('dayRevenueCents')}
            info={t('dashboard.trendInfo.dayRevenue', tr)}
          />
        )}
        {canSeeMoney && (
          <TrendStatCard
            title={t('dashboard.revenuePerSession')}
            value={formatMoney(Math.round(avg('avgRevenueCentsPerSession')), companyCurrency)}
            data={pluck('avgRevenueCentsPerSession')}
            info={t('dashboard.trendInfo.revenuePerSession', tr)}
          />
        )}
      </StatGrid>
    );
  }

  // Every chart of the Live view by widget id; `visible` holds the
  // permission gates: a saved layout only orders and hides, it never shows a
  // chart the user may not see.
  const chartWidgets: Record<string, DashboardWidgetView> = {
    'chart.aiInsights': {
      name: t('aiInsights.activeInsights'),
      visible: operatorView && canReadInsights && featureFlags.flags.aiInsightsEnabled,
      render: () => <ActiveInsightsWidget />,
    },
    'chart.stationStatus': {
      name: t('charts.stationStatus'),
      visible: operatorView,
      render: () => (
        <StationStatusChart
          data={stationStatus.data ?? []}
          info={t('dashboard.info.stationStatus')}
          state={queryState(stationStatus)}
        />
      ),
    },
    'chart.securityEvents': {
      name: t('dashboard.securityEvents.title'),
      visible: operatorView && canReadSecurityEvents,
      render: () => <SecurityEventsCard />,
    },
    'chart.utilization': {
      name: t('charts.topUtilization'),
      visible: operatorView,
      render: () => (
        <UtilizationChart
          data={utilization.data ?? []}
          actions={dateControl(utilRange)}
          info={t('dashboard.info.utilization')}
          state={queryState(utilization)}
        />
      ),
    },
    'chart.energy': {
      name: t('charts.energyDelivered'),
      visible: operatorView,
      render: () => (
        <EnergyChart
          data={energyHistory.data ?? []}
          actions={dateControl(energy)}
          info={t('dashboard.info.energyChart')}
          state={queryState(energyHistory)}
        />
      ),
    },
    'chart.sessions': {
      name: t('charts.sessionsPerDay'),
      visible: operatorView,
      render: () => (
        <SessionsChart
          data={sessionHistory.data ?? []}
          actions={dateControl(sessions)}
          info={t('dashboard.info.sessionsChart')}
          state={queryState(sessionHistory)}
        />
      ),
    },
    'chart.revenue': {
      name: t('charts.revenuePerDay'),
      visible: operatorView && canSeeMoney,
      render: () => (
        <RevenueChart
          data={revenueHistory.data ?? []}
          currency={companyCurrency}
          currencyError={company.isError}
          onRetry={company.refetch}
          actions={dateControl(revenue)}
          info={t('dashboard.info.revenueChart')}
          state={queryState(revenueHistory)}
        />
      ),
    },
    'chart.paymentBreakdown': {
      name: t('charts.paymentBreakdown'),
      visible: operatorView && canSeeMoney,
      render: () => (
        <PaymentBreakdownChart
          data={paymentBreakdown.data ?? []}
          info={t('dashboard.info.paymentBreakdown')}
          state={queryState(paymentBreakdown)}
        />
      ),
    },
    'chart.peakUsage': {
      name: t('charts.peakUsage'),
      visible: operatorView,
      render: () => (
        <PeakUsageChart
          data={peakUsage.data ?? []}
          actions={dateControl(peak)}
          info={t('dashboard.info.peakUsage')}
          state={queryState(peakUsage)}
        />
      ),
    },
    'chart.activeSessions': {
      name: t('charts.activeSessions'),
      visible: operatorView && canSeeSessions,
      render: () => (
        <ChartCard
          title={t('charts.activeSessions')}
          info={t('dashboard.info.activeSessionsTable')}
        >
          {activeSessions.isLoadingError ? (
            <ErrorState
              onRetry={() => {
                void activeSessions.refetch();
              }}
            />
          ) : (
            <div className="space-y-4">
              <SessionsTable
                compact
                sessions={activeSessions.data?.data}
                page={activeSessionsPage}
                totalPages={activeSessionsTotalPages}
                onPageChange={setActiveSessionsPage}
                timezone={timezone}
                isLoading={activeSessions.isLoading}
                emptyMessage={t('charts.noActiveSessions')}
                sort={activeSessionsTableSort}
                sortKeys={ALL_SESSIONS_SORT_KEYS}
              />
              {/* SessionsTable renders no page controls: every caller adds them. */}
              <Pagination
                page={activeSessionsPage}
                totalPages={activeSessionsTotalPages}
                onPageChange={setActiveSessionsPage}
              />
            </div>
          )}
        </ChartCard>
      ),
    },
    'chart.loadManagement': {
      name: t('dashboard.loadManagement.title'),
      visible: operatorView && canReadLoadManagement,
      render: () => <LoadManagementWidget />,
    },
    'chart.siteLayout3d': {
      name: t('dashboard.siteLayout.title'),
      visible: operatorView && canReadSites,
      render: () => (
        <SiteLayoutWidget
          siteId={siteLayoutItem?.siteId ?? null}
          siteUnavailable={siteLayoutItem?.siteUnavailable === true}
          onSiteChange={setLayoutSite}
        />
      ),
    },
    'chart.stationMap': {
      name: t('dashboard.siteMap'),
      visible: operatorView,
      render: () => <StationMapChart info={t('dashboard.info.siteMap')} />,
    },
    'chart.locationsByCity': {
      name: t('dashboard.locationsByCity'),
      visible: operatorView,
      render: () => (
        <LocationsByCityChart
          data={locationsByCity.data}
          info={t('dashboard.locationsByCityInfo')}
          state={queryState(locationsByCity)}
        />
      ),
    },
    'chart.evsesByConnectorType': {
      name: t('dashboard.evsesByConnectorType'),
      visible: operatorView,
      render: () => (
        <EvsesByConnectorTypeChart
          data={evsesByConnectorType.data ?? []}
          info={t('dashboard.evsesByConnectorTypeInfo')}
          state={queryState(evsesByConnectorType)}
        />
      ),
    },
    'chart.plugAndCharge': {
      name: t('dashboard.plugAndCharge'),
      visible: operatorView,
      render: () => (
        <PlugAndChargeChart
          data={plugAndCharge.data}
          actions={dateControl(pncRange)}
          info={t('dashboard.plugAndChargeInfo')}
          state={queryState(plugAndCharge)}
        />
      ),
    },
    'chart.freeVend': {
      name: t('dashboard.freeVend'),
      visible: operatorView,
      render: () => (
        <FreeVendChart
          data={freeVend.data}
          actions={dateControl(freeVendRange)}
          info={t('dashboard.freeVendInfo')}
          state={queryState(freeVend)}
        />
      ),
    },
    'chart.fleetEnergy': {
      name: t('dashboard.fleet.energyChart'),
      visible: fleetUserView,
      render: () => (
        <EnergyChart
          title={t('dashboard.fleet.energyChart')}
          data={fleetSummary.data?.history ?? []}
          info={t('dashboard.fleet.energyChartInfo')}
          state={queryState(fleetSummary)}
        />
      ),
    },
    'chart.fleetSessions': {
      name: t('dashboard.fleet.sessionsChart'),
      visible: fleetUserView,
      render: () => (
        <SessionsChart
          title={t('dashboard.fleet.sessionsChart')}
          data={(fleetSummary.data?.history ?? []).map((d) => ({
            date: d.date,
            count: d.sessions,
          }))}
          info={t('dashboard.fleet.sessionsChartInfo')}
          state={queryState(fleetSummary)}
        />
      ),
    },
    'chart.fleetCost': {
      name: t('dashboard.fleet.costChart'),
      visible: fleetUserView && canSeeMoney,
      render: () => (
        <RevenueChart
          title={t('dashboard.fleet.costChart')}
          seriesName={t('dashboard.fleet.cost')}
          data={(fleetSummary.data?.history ?? []).map((d) => ({
            date: d.date,
            revenueCents: d.costCents ?? 0,
            sessionCount: d.sessions,
          }))}
          currency={fleetSummary.data?.currency ?? companyCurrency}
          currencyError={company.isError}
          onRetry={company.refetch}
          info={t('dashboard.fleet.costChartInfo')}
          state={queryState(fleetSummary)}
        />
      ),
    },
    'chart.fleetInvoices': {
      name: t('dashboard.fleet.invoicesChart'),
      // The API leaves the invoices out without invoices:read: "No fleet invoices" would be wrong.
      visible: fleetUserView && fleetBilling && canReadInvoices,
      render: () => (
        <FleetInvoicesWidget
          invoices={fleetSummary.data?.invoices ?? []}
          state={queryState(fleetSummary)}
          viewAllTo={fleetInvoicesTarget}
        />
      ),
    },
    'chart.financeRevenue': {
      name: t('dashboard.finance.revenueByMonth'),
      visible: financeView,
      render: () => <FinanceRevenueWidget />,
    },
    'chart.financeOutstandingByAge': {
      name: t('dashboard.finance.outstandingByAge'),
      visible: financeView,
      render: () => <FinanceOutstandingByAgeWidget />,
    },
    'chart.financeOverdueInvoices': {
      name: t('dashboard.finance.overdueInvoices'),
      visible: financeView,
      render: () => <FinanceOverdueInvoicesWidget />,
    },
    'chart.financePaymentsToAssign': {
      name: t('dashboard.finance.paymentsToAssign'),
      visible: financeView && canSeeMoney,
      render: () => <FinancePaymentsToAssignWidget />,
    },
    'chart.localControllerStatus': {
      name: t('dashboard.localControllers.statusTitle'),
      visible: localControllerView,
      render: () => (
        <LocalControllerStatusChart
          data={localControllerNow.data}
          info={t('dashboard.localControllers.statusInfo')}
          state={queryState(localControllerNow)}
        />
      ),
    },
    'chart.localControllerHeldMessages': {
      name: t('dashboard.localControllers.heldMessagesTitle'),
      visible: localControllerView,
      render: () => (
        <LocalControllerHeldMessagesChart
          data={localControllerPeriod.data}
          actions={dateControl(lcRange)}
          info={t('dashboard.localControllers.heldMessagesInfo')}
          state={queryState(localControllerPeriod)}
        />
      ),
    },
    'chart.localControllerBudget': {
      name: t('dashboard.localControllers.budgetTitle'),
      visible: localControllerView,
      render: () => (
        <LocalControllerBudgetChart
          data={localControllerNow.data}
          info={t('dashboard.localControllers.budgetInfo')}
          state={queryState(localControllerNow)}
        />
      ),
    },
    'chart.simStates': {
      name: t('dashboard.sims.statesTitle'),
      visible: simView,
      render: () => (
        <SimStatesChart
          data={simNow.data}
          info={t('dashboard.sims.statesInfo')}
          state={queryState(simNow)}
        />
      ),
    },
    'chart.simDataLimit': {
      name: t('dashboard.sims.dataLimitTitle'),
      visible: simView,
      render: () => (
        <SimDataLimitChart
          data={simNow.data}
          info={t('dashboard.sims.dataLimitInfo')}
          state={queryState(simNow)}
        />
      ),
    },
    'chart.simDataUsage': {
      name: t('dashboard.sims.dataUsageTitle'),
      visible: simView,
      render: () => (
        <SimDataUsageChart
          data={simUsage.data}
          actions={dateControl(simUsageRange)}
          info={t('dashboard.sims.dataUsageInfo')}
          state={queryState(simUsage)}
        />
      ),
    },
    'chart.simAlerts': {
      name: t('dashboard.sims.alertsTitle'),
      visible: simView,
      render: () => (
        <SimAlertsChart
          data={simAlerts.data}
          actions={dateControl(simAlertsRange)}
          info={t('dashboard.sims.alertsInfo')}
          state={queryState(simAlerts)}
        />
      ),
    },
    'chart.workerJobsByQueue': {
      name: t('dashboard.worker.jobsByQueueTitle'),
      visible: workerView,
      render: () => (
        <WorkerJobsByQueueChart
          data={workerQueues.data}
          info={t('dashboard.worker.jobsByQueueInfo')}
          state={queryState(workerQueues)}
          footer={<WorkerLogsFooter to={WORKER_LOGS_PATH} />}
        />
      ),
    },
    'chart.workerJobThroughput': {
      name: t('dashboard.worker.throughputTitle'),
      visible: workerView,
      render: () => (
        <WorkerJobThroughputChart
          data={workerHours.data}
          info={t('dashboard.worker.throughputInfo')}
          state={queryState(workerHours)}
        />
      ),
    },
    'chart.workerJobDuration': {
      name: t('dashboard.worker.durationTitle'),
      visible: workerView,
      render: () => (
        <WorkerJobDurationChart
          data={workerQueues.data}
          info={t('dashboard.worker.durationInfo')}
          state={queryState(workerQueues)}
        />
      ),
    },
    'chart.cronJobs': {
      name: t('dashboard.worker.cronJobsTitle'),
      visible: workerView,
      render: () => (
        <CronJobsCard
          info={t('dashboard.worker.cronJobsInfo')}
          footer={<WorkerLogsFooter to={`${WORKER_LOGS_PATH}&queue=cron-jobs`} />}
        />
      ),
    },
    'chart.fleetChargingSessions': {
      name: t('dashboard.fleet.chargingSessions'),
      // A fleet user's fleets only: operators keep the Active Sessions item.
      visible: fleetUserView && canSeeSessions,
      render: () => <FleetChargingSessionsWidget fleetId={fleetPick?.id ?? null} />,
    },
  };

  // The hidden charts the user may see, offered back while customizing.
  const hiddenWidgets =
    dashboardLayout.layout == null
      ? []
      : [...dashboardLayout.layout.charts.map((i) => ({ item: i, widget: chartWidgets[i.id] }))]
          .filter(({ item, widget }) => item.hidden && widget?.visible === true)
          .map(({ item, widget }) => ({ id: item.id, name: widget?.name ?? item.id }));

  return (
    <>
      {canSeeMoney && company.isError && <ErrorState onRetry={company.refetch} />}
      {operatorView && <NotRenewedNotice />}
      {editing && dashboardLayout.layout != null && (
        <DashboardCustomizeBar
          hidden={hiddenWidgets}
          onShow={showChart}
          onReset={dashboardLayout.reset}
          isResetting={dashboardLayout.isResetting}
        />
      )}
      {/* Historical and Trend keep the Live cards' height so the charts do not
          jump between modes; both share one grid cell, so the taller one sets it, and
          the rows of the shorter one grow to fill it. */}
      {chartsAvailable && (
        <div className="grid">
          {mode !== 'live' && (
            <div
              className="invisible col-start-1 row-start-1 hidden space-y-4 lg:block"
              aria-hidden="true"
            >
              {renderLiveStatCards()}
            </div>
          )}
          <div className="col-start-1 row-start-1 grid grid-cols-[minmax(0,1fr)] gap-4">
            {mode === 'live' && renderLiveStatCards()}
            {mode === 'historical' && renderHistoricalStatCards()}
            {mode === 'trend' && renderTrendStatCards()}
          </div>
        </div>
      )}

      {financeView && <FinanceSection canReadPayments={canSeeMoney} />}

      {/* The feature flags decide whether Active insights shows above the
          charts: render the panels once they answered, so the grid never
          shifts under a panel being moved. */}
      {(chartsAvailable || financeView) &&
        (layout == null || featureFlags.isLoading ? (
          <LoadingLogo size="inline" />
        ) : (
          renderCharts(layout.charts, chartWidgets, editing)
        ))}
    </>
  );
}

/**
 * Whether the user has charging content (stat cards and layout charts): the
 * site and company data need dashboard:read, the fleet items a fleet user with
 * fleets:read while Fleets is on. A user with neither sees the finance cards only.
 */
function useChartsAvailable(): boolean {
  const operatorView = useHasPermission('dashboard:read');
  const canReadFleets = useHasPermission('fleets:read');
  const isFleetUser = useIsFleetUser();
  const featureFlags = useFeatureFlags();
  return operatorView || (canReadFleets && isFleetUser && featureFlags.flags.fleetEnabled);
}

/**
 * The finance cards and panels: the Finance Manager's Dashboard only.
 * They need invoices:read and every site, as the finance routes do, and no operator
 * Dashboard (dashboard:read), so admins and operators never see them.
 */
function useShowFinance(): boolean {
  const canReadInvoices = useHasPermission('invoices:read');
  const operatorView = useHasPermission('dashboard:read');
  const hasAllSiteAccess = useHasAllSiteAccess();
  const isFleetUser = useIsFleetUser();
  return canReadInvoices && !operatorView && hasAllSiteAccess && !isFleetUser;
}

export function Dashboard(): React.JSX.Element {
  const { t } = useTranslation();
  useUpdateCheck();
  // Historical and Trend read the site snapshots: dashboard:read only.
  const operatorView = useHasPermission('dashboard:read');
  const chartsAvailable = useChartsAvailable();
  const showFinance = useShowFinance();
  const canReadInvoices = useHasPermission('invoices:read');
  const isFleetUser = useIsFleetUser();
  const hasAllSiteAccess = useHasAllSiteAccess();
  // The finance cards show the whole company: they need every site.
  const financeNeedsAllSites = canReadInvoices && !isFleetUser && !hasAllSiteAccess;
  const [mode, setMode] = useState<DashboardMode>('live');
  const [editing, setEditing] = useState(false);
  const historical = useDateRange();

  // Nothing of the Dashboard is for this user: say so, never an empty page.
  if (!operatorView && !chartsAvailable && !showFinance) {
    return <AccessRefused reason={financeNeedsAllSites ? 'allSites' : 'permission'} />;
  }

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('dashboard.title')}
        iconActions={
          mode === 'live' && (chartsAvailable || showFinance) ? (
            <DashboardCustomizeButton editing={editing} onEditingChange={setEditing} />
          ) : null
        }
        actions={
          operatorView ? (
            <ModeToggle
              mode={mode}
              onModeChange={(next) => {
                setMode(next);
                // Customizing applies to the Live view only.
                if (next !== 'live') setEditing(false);
              }}
              range={historical}
            />
          ) : null
        }
      />
      <DashboardBody
        mode={mode}
        editing={mode === 'live' && editing}
        fromDate={historical.effectiveFrom}
        toDate={historical.effectiveTo}
      />
    </div>
  );
}
