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

/** "5 minutes ago", "yesterday", "3 days ago" in the UI language. */
export function formatRelative(iso: string | null | undefined, lng: string, now = Date.now()): string {
  if (!iso) return '';
  const diff = (new Date(iso).getTime() - now) / 1000;
  const rtf = new Intl.RelativeTimeFormat(intlLocale(lng), { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return formatDate(iso, lng);
}
