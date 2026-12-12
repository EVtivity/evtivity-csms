// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import configTemplate from '../ConfigTemplateDetail.tsx?raw';
import configTemplatePush from '../ConfigTemplatePushDetail.tsx?raw';
import conformanceRun from '../ConformanceDetail.tsx?raw';
import firmwareCampaign from '../FirmwareCampaignDetail.tsx?raw';
import firmwareProgress from '../FirmwareCampaignProgressDetail.tsx?raw';
import pricingGroup from '../PricingGroupDetail.tsx?raw';
import roamingTariff from '../RoamingTariffMappingDetail.tsx?raw';
import smartChargingPush from '../SmartChargingPushDetail.tsx?raw';
import smartChargingTemplate from '../SmartChargingTemplateDetail.tsx?raw';
import tariff from '../TariffDetail.tsx?raw';
import detailPage from '../../components/ui/detail-page.tsx?raw';
import token from '../TokenDetail.tsx?raw';

// These draw their header through the shared DetailPage, checked first.
const SHELL_PAGES: Record<string, string> = {
  conformanceRun,
  pricingGroup,
  roamingTariff,
  tariff,
  token,
  configTemplate,
  configTemplatePush,
  firmwareCampaign,
  firmwareProgress,
  smartChargingPush,
  smartChargingTemplate,
};

describe('Detail page headers on phones', () => {
  it('DetailPage wraps its title row instead of pushing Prev and Next off the screen', () => {
    expect(detailPage).toMatch(/className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2"/);
    // The title shrinks and a long name breaks.
    expect(detailPage).toMatch(/<h1 className="[^"]*\bwrap-anywhere\b[^"]*"/);
    expect(detailPage).toContain('<div className="min-w-0">');
  });
  for (const [name, source] of Object.entries(SHELL_PAGES)) {
    it(`${name} draws its header through DetailPage`, () => {
      expect(source).toMatch(/<DetailPage\b/);
      expect(source).not.toMatch(/<h1\b/);
    });
  }
});
