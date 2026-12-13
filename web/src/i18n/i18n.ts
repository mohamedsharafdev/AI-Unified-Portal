import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';

export type Language = 'en' | 'ar';
export const LANGUAGES: readonly Language[] = ['en', 'ar'];
const KEY = 'portal.language';

export const dirOf = (lng: string): 'rtl' | 'ltr' => (lng === 'ar' ? 'rtl' : 'ltr');

/** Language before the profile loads: last choice on this device, else the browser's. */
export function initialLanguage(): Language {
  const stored = localStorage.getItem(KEY);
  if (stored === 'en' || stored === 'ar') return stored;
  return navigator.language?.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

export function rememberLanguage(lng: Language): void {
  localStorage.setItem(KEY, lng);
}

/** Sets lang and dir on <html> so the browser, screen readers and Mantine agree. */
export function applyDocumentLanguage(lng: Language): void {
  document.documentElement.lang = lng;
  document.documentElement.dir = dirOf(lng);
}

// English is bundled (it is also the fallback); Arabic loads on first use, so the first visit
// downloads one language only. changeLanguage('ar') waits for it.
const lazyLanguages = {
  type: 'backend' as const,
  init: () => undefined,
  read: (lng: string, _ns: string, done: (err: unknown, data?: Record<string, unknown>) => void) => {
    if (lng !== 'ar') return done(null, {});
    import('./locales/ar.json').then(
      (m) => done(null, m.default),
      (e: unknown) => done(e),
    );
  },
};

void i18n
  .use(lazyLanguages)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en } },
    partialBundledLanguages: true,
    lng: initialLanguage(),
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
    returnNull: false,
  });

export default i18n;
