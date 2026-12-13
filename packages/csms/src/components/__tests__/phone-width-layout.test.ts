// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import eventSettings from '../EventSettingsLayout.tsx?raw';
import electricityRates from '../SiteElectricityRatesTab.tsx?raw';
import maintenance from '../SiteMaintenanceTab.tsx?raw';
import certificates from '../StationCertificates.tsx?raw';
import chargingProfiles from '../StationChargingProfilesTab.tsx?raw';
import configurations from '../StationConfigurationsTab.tsx?raw';
import compactLabel from '../compact-button-label.ts?raw';
import displayMessages from '../StationDisplayMessages.tsx?raw';
import simulate from '../StationSimulate.tsx?raw';
import popularTimes from '../charts/PopularTimesChart.tsx?raw';
import generateReport from '../reports/GenerateTab.tsx?raw';
import reportSchedules from '../reports/SchedulesTab.tsx?raw';
import fleetInvoices from '../fleet/FleetInvoicesCard.tsx?raw';
import fleetBilling from '../fleet/FleetBillingTab.tsx?raw';
import fleetDetail from '../../pages/FleetDetail.tsx?raw';
import panelTree from '../load-management/PanelTree.tsx?raw';
import sessionDetails from '../session/SessionDetailsTab.tsx?raw';
import smartChargingTemplate from '../../pages/SmartChargingTemplateDetail.tsx?raw';
import supportCase from '../../pages/SupportCaseDetail.tsx?raw';
import aiInsight from '../../pages/AiInsightDetail.tsx?raw';
import descriptionList from '../ui/description-list.tsx?raw';

describe('Phone-width layouts', () => {
  it('stacks the site Electricity Rates and Maintenance headers over their actions until sm', () => {
    // TabPanel stacks its header over its actions until sm.
    expect(electricityRates).toContain('<TabPanel');
    expect(electricityRates).toContain(
      '<div className="flex flex-wrap items-center gap-2 sm:justify-end">',
    );
    expect(maintenance).toContain('<TabPanel');
  });

  it('wraps the station tab header actions so a long label keeps its own width', () => {
    for (const source of [certificates, chargingProfiles, displayMessages]) {
      expect(source).toContain('className="flex flex-wrap gap-2 *:grow sm:*:grow-0"');
    }
    for (const source of [certificates, chargingProfiles, configurations, displayMessages]) {
      // Two fixed columns cut "Refresh from Station" and "View Composite Schedule" off.
      expect(source).not.toContain('grid grid-cols-2 gap-2 [&>*:last-child:nth-child(odd)]');
    }
  });

  it('keeps the Configurations search and its three buttons on one row from sm', () => {
    expect(configurations).toContain('actionsPosition="fill"');
    // The search grows and shrinks (at least 10rem) instead of a fixed max width.
    expect(configurations).toContain('className="w-full sm:w-auto sm:min-w-40 sm:flex-1"');
    // Icon only between sm and 85rem, the label kept for screen readers; phones keep it.
    // Refresh and Push are the shared buttons with `compact`; the Edit link uses the same class.
    expect(compactLabel).toContain("COMPACT_BUTTON_LABEL = 'sm:max-[85rem]:sr-only'");
    expect(configurations.match(/<span className=\{COMPACT_BUTTON_LABEL\}>/g)).toHaveLength(1);
    expect(configurations.match(/<(RefreshButton|UploadButton)\b[^>]*?\bcompact\b/gs)).toHaveLength(
      2,
    );
    // Each control takes the row on phones (the Edit link too, drawn as a button).
    expect(configurations.match(/'grow sm:grow-0'|"grow sm:grow-0"/g)).toHaveLength(3);
  });

  it('lets a simulator action label take two lines inside its button', () => {
    expect(simulate).toContain('className="relative w-full min-w-0"');
    expect(simulate).toContain('whitespace-normal text-center leading-tight');
  });

  it('fits the seven Popular Times days in one row', () => {
    // The shared segmented control, compact (no side padding on phones), full width on phones.
    expect(popularTimes).toMatch(/<SegmentedControl[\s\S]*?size="compact"/);
    expect(popularTimes).toContain('className="w-full sm:w-auto"');
  });

  it('lets the report date range inputs share the row', () => {
    // The shared range with fullWidth: both days min-w-0 flex-1 at every width.
    for (const source of [generateReport, reportSchedules]) {
      expect(source).toMatch(/<DateRangeControl\n\s+fullWidth\n/);
      expect(source).not.toContain('<DateInput');
    }
  });

  it('keeps the event settings columns within the page', () => {
    expect(eventSettings).toContain('className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_1fr]"');
    expect(eventSettings.match(/<div className="min-w-0 space-y-4">/g)).toHaveLength(2);
  });

  it('keeps the load management rows on one line with truncated names', () => {
    // The tree rows never wrap on a phone: names truncate, badges keep their size.
    expect(panelTree).toContain('<span className="min-w-0 truncate">{circuit.name}</span>');
    expect(panelTree).toContain(
      'className={`flex w-full min-w-0 items-center gap-1 rounded-sm px-2 py-1',
    );
    expect(panelTree).toContain(
      '<StationOnlineBadge isOnline={station.isOnline} className="shrink-0" />',
    );
  });

  it('lets a value and its note break onto the next line in detail rows', () => {
    for (const source of [sessionDetails, supportCase]) {
      expect(source).toContain('<div className="min-w-0 flex-1 wrap-anywhere">{children}</div>');
    }
    // A space between the token and its type, and between the PCID and its status badge:
    // without one the browser cannot break the line there.
    expect(sessionDetails).toContain("</EntityLink>{' '}");
    expect(sessionDetails).toMatch(/<\/span>\{' '\}\s+<Badge/);
    expect(supportCase).not.toContain(
      '<span className="ml-2 text-muted-foreground">({caseDetail.driverEmail})</span>',
    );
  });

  it('keeps the fleet Billing card and its sub-tabs within a phone', () => {
    // The status badge stays on the title row; the switch is the shared settings row, which
    // wraps its help sentence beside the switch.
    expect(fleetBilling).toContain('actionsPosition="inline"');
    expect(fleetBilling).toContain('<SettingToggleRow');
    expect(fleetBilling).not.toContain('<Toggle');
    // The sub-tabs are the shared tab list, which scrolls sideways inside itself on a phone.
    expect(fleetDetail).toMatch(
      /<Tabs value=\{billingSubTab\} onValueChange=\{setBillingSubTab\}>\s+<TabsList>/,
    );
  });

  it('keeps the fleet invoice month and Generate Invoice on one row at 375 px', () => {
    // One row that never wraps: the month picker fills what the button leaves (min-w-0, so a
    // long month name shortens inside the picker instead of pushing the row wider).
    expect(fleetInvoices).toContain('<div className="flex w-full items-end gap-2 sm:w-auto">');
    expect(fleetInvoices).not.toContain('<div className="flex flex-wrap items-end gap-2">');
    expect(fleetInvoices).toContain('className="min-w-0 flex-1 sm:flex-none"');
    expect(fleetInvoices).toContain('className="w-full sm:w-48"');
    // The month names ("septiembre de 2026") and "Rechnung erstellen" do not both fit in the
    // 293 px of a 375 px card: below sm the button shows its icon, the label kept for screen
    // readers and as the title (PHONE_COMPACT_BUTTON_LABEL).
    expect(fleetInvoices).toMatch(
      /<GenerateButton[\s\S]*?phoneCompact[\s\S]*?className="shrink-0"/,
    );
    expect(compactLabel).toContain("PHONE_COMPACT_BUTTON_LABEL = 'max-sm:sr-only'");
  });

  it('stacks the insight detail labels over their values until sm', () => {
    // The shared DescriptionList inline layout: one column on phones, a label column from sm.
    expect(aiInsight).toContain('<DescriptionList>');
    expect(descriptionList).toContain(
      "inline: 'grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]",
    );
  });

  it('wraps the smart charging template actions', () => {
    expect(smartChargingTemplate).toContain('actionsClassName="*:grow sm:*:grow-0"');
  });
});
