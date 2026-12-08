import type { Language } from '../i18n/i18n';
import type { LocalizedText } from '../api/types';

/**
 * Dates and numbers. Arabic uses Western (Latin) digits, as is usual in the
 * UAE public sector and so request numbers, dates and amounts read the same in
 * both languages. One switch here changes it everywhere.
 */
export const intlLocale = (lng: Language | string): string => (lng === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB');

export function formatDate(iso: string | null | undefined, lng: string): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat(intlLocale(lng), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

export function formatDateTime(iso: string | null | undefined, lng: string): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat(intlLocale(lng), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

export function formatNumber(n: number, lng: string): string {
  return new Intl.NumberFormat(intlLocale(lng)).format(n);
}

/** Label in the UI language, English when no Arabic text was given. */
export function localized(text: LocalizedText | undefined, lng: string): string {
  if (!text) return '';
  return (lng === 'ar' && text.ar) || text.en;
}
