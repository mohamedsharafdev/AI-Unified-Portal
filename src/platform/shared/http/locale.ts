/** Locale from Accept-Language: Arabic when preferred, English otherwise. The portal always sends its UI language first. */
export function localeOf(acceptLanguage?: string): 'ar' | 'en' {
  return /^\s*ar\b/i.test(acceptLanguage ?? '') ? 'ar' : 'en';
}
