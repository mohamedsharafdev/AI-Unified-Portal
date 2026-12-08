import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiClient } from '../api/client';
import type { Me } from '../api/types';
import type { Auth } from '../auth/auth';
import { applyDocumentLanguage, type Language, rememberLanguage } from '../i18n/i18n';

interface Session {
  api: ApiClient;
  auth: Auth;
  me: Me;
  language: Language;
  setLanguage: (lng: Language) => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}

export const useApi = (): ApiClient => useSession().api;

/** The signed-in user and the UI language, saved to their profile so it follows them across devices. */
export function SessionProvider({ api, auth, me, children }: { api: ApiClient; auth: Auth; me: Me; children: ReactNode }) {
  const { i18n } = useTranslation();
  const qc = useQueryClient();
  const language = (i18n.language === 'ar' ? 'ar' : 'en') as Language;

  const setLanguage = useCallback(
    async (lng: Language) => {
      await i18n.changeLanguage(lng);
      applyDocumentLanguage(lng);
      rememberLanguage(lng);
      // Save the preference before anything refetches /me, or the old value would switch the language back.
      try {
        const updated = await api.put<Me>('/me/preferences', { locale: lng });
        qc.setQueryData(['me'], updated);
      } catch {
        // The switch already applied on this device; saving the preference is best effort.
      }
      // Names of services and stages come back in the request language.
      await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    },
    [api, i18n, qc],
  );

  const value = useMemo(() => ({ api, auth, me, language, setLanguage }), [api, auth, me, language, setLanguage]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Loads /me once signed in. */
export function useMeQuery(api: ApiClient | null) {
  return useQuery({
    queryKey: ['me'],
    queryFn: () => api!.get<Me>('/me'),
    enabled: !!api,
    staleTime: 5 * 60_000,
  });
}
