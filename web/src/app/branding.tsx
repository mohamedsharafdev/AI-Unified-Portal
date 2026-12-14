import { createContext, type ReactNode, useContext, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isAccent, isCustomAccent } from '../theme/accents';

/** The organisation's name, colour and logo (set in the Studio; public, so the sign-in screens can use it). */
export interface Branding {
  portalName: string | null;
  portalNameAr: string | null;
  accent: string;
  logoVersion: string | null;
}

interface BrandingState {
  branding: Branding | null;
  slug: string | null;
  setBranding: (b: Branding | null, slug?: string | null) => void;
}

export const BrandingContext = createContext<BrandingState>({ branding: null, slug: null, setBranding: () => undefined });

export const useBranding = () => useContext(BrandingContext);

export const accentOf = (b: Branding | null): string => (b && (isAccent(b.accent) || isCustomAccent(b.accent)) ? b.accent : 'masar');

export const logoUrl = (slug: string, version: string) => `/api/v1/public/logo?tenant=${encodeURIComponent(slug)}&v=${encodeURIComponent(version)}`;

/** The portal's name in the current language: the organisation's own, else the product name. */
export function usePortalName(): string {
  const { t, i18n } = useTranslation();
  const { branding } = useBranding();
  const own = i18n.language === 'ar' ? (branding?.portalNameAr ?? branding?.portalName) : branding?.portalName;
  return own || t('app.name');
}

/** Keeps the browser tab title on the organisation's name. */
export function DocumentTitle({ children }: { children: ReactNode }) {
  const name = usePortalName();
  useEffect(() => {
    document.title = name;
  }, [name]);
  return <>{children}</>;
}

export async function fetchBranding(slug: string): Promise<Branding | null> {
  try {
    const res = await fetch(`/api/v1/public/branding?tenant=${encodeURIComponent(slug)}`, { headers: { Accept: 'application/json' } });
    return res.ok ? ((await res.json()) as Branding) : null;
  } catch {
    return null;
  }
}
