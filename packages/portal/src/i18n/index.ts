// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DRIVER_STATUS_LABELS, withStatusLabels } from '@evtivity/lib/charger-status';
import { initialUiLanguage, isUiLanguage } from '@evtivity/lib/languages';
import en from './locales/en.json';

// The stored driver language, else the browser language, else English. Read
// without a request, so the Unable to Connect page (shown while the API is down)
// is in the driver's language.
function getInitialLanguage(): string {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem('portal_language');
  } catch (err) {
    console.warn('Could not read the saved language, using the browser language', err);
  }
  const browser = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  return initialUiLanguage(stored, browser);
}

const savedLanguage = getInitialLanguage();

// The page language follows the UI language, so screen readers read the text in
// that language (WCAG 3.1.1). index.html starts with lang="en".
i18n.on('languageChanged', (lng: string) => {
  document.documentElement.lang = lng;
});

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: withStatusLabels(en, DRIVER_STATUS_LABELS.en) },
  },
  lng: savedLanguage,
  fallbackLng: {
    'zh-TW': ['zh', 'en'],
    default: ['en'],
  },
  interpolation: {
    escapeValue: false,
  },
  initAsync: false,
});

// Resolves once the saved language bundle is loaded and active. main.tsx waits for it before
// the first render, so no page (the login session-expired notice included) shows English first.
export const i18nReady: Promise<void> =
  savedLanguage === 'en' ? Promise.resolve() : loadLanguage(savedLanguage);

// A language the UI has no bundle for (a removed language such as ko still
// stored on an account) shows English instead of failing the bundle import.
export async function loadLanguage(requested: string): Promise<void> {
  const lang = isUiLanguage(requested) ? requested : 'en';
  if (lang === 'en' || i18n.hasResourceBundle(lang, 'translation')) {
    await i18n.changeLanguage(lang);
    return;
  }
  const module = (await import(`./locales/${lang}.json`)) as { default: { status: object } };
  i18n.addResourceBundle(
    lang,
    'translation',
    withStatusLabels(module.default, DRIVER_STATUS_LABELS[lang]),
  );
  await i18n.changeLanguage(lang);
}

export default i18n;
