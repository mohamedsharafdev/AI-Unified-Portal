import { Button, Center, Loader, Stack, Text, Title } from '@mantine/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClient, ApiError } from '../api/client';
import { Auth, CALLBACK_PATH, type LoginConfig } from '../auth/auth';
import { resolveTenantSlug, tenantForHost } from '../auth/tenant';
import { applyDocumentLanguage, type Language, rememberLanguage } from '../i18n/i18n';
import { fetchBranding, usePortalName, useBranding } from './branding';
import { SessionProvider, useMeQuery } from './session';

type Phase = { kind: 'loading' } | { kind: 'no-tenant' } | { kind: 'not-configured' } | { kind: 'failed'; auth?: Auth } | { kind: 'ready'; auth: Auth };

const SIGNED_IN_AT = 'portal.signedInAt';

/**
 * Gets the user signed in before any screen renders:
 * tenant slug → public login configuration → OIDC redirect (or callback) → /me.
 * A 401 right after a fresh sign-in means the user is not provisioned or is
 * inactive; it shows a message instead of redirecting in a loop.
 */
export function Bootstrap({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const started = useRef(false);
  const { setBranding } = useBranding();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const slug = resolveTenantSlug() ?? (await tenantForHost());
      if (!slug) return setPhase({ kind: 'no-tenant' });
      // Name, colour and logo first, so even the sign-in screens look like the organisation's portal.
      void fetchBranding(slug).then((b) => setBranding(b, slug));
      let config: LoginConfig;
      try {
        const res = await fetch(`/api/v1/public/login-config?tenant=${encodeURIComponent(slug)}`, { headers: { Accept: 'application/json' } });
        if (res.status === 404 || res.status === 400) return setPhase({ kind: 'not-configured' });
        if (!res.ok) return setPhase({ kind: 'failed' });
        config = (await res.json()) as LoginConfig;
      } catch {
        return setPhase({ kind: 'failed' });
      }
      const auth = new Auth(config);
      try {
        if (window.location.pathname === CALLBACK_PATH) {
          const to = await auth.completeSignIn();
          sessionStorage.setItem(SIGNED_IN_AT, String(Date.now()));
          window.history.replaceState(null, '', to);
        } else if (!(await auth.user())) {
          await auth.signIn();
          return; // the browser is leaving for the IdP
        }
        // Opening the portal (or coming back from sign-in) lands on the inbox; Home stays one click away.
        if (window.location.pathname === '/') window.history.replaceState(null, '', '/tasks/inbox' + window.location.search);
        setPhase({ kind: 'ready', auth });
      } catch {
        setPhase({ kind: 'failed', auth });
      }
    })();
  }, [setBranding]);

  switch (phase.kind) {
    case 'loading':
      return <FullPage busy title={t('auth.signingIn')} />;
    case 'no-tenant':
      return <FullPage title={t('auth.noTenant')} />;
    case 'not-configured':
      return <FullPage title={t('auth.notConfigured')} />;
    case 'failed':
      return (
        <FullPage
          title={t('auth.failed')}
          action={phase.auth ? () => void phase.auth!.signIn('/') : () => window.location.reload()}
          actionLabel={t('auth.tryAgain')}
        />
      );
    case 'ready':
      return <SignedIn auth={phase.auth}>{children}</SignedIn>;
  }
}

/** A 401 within a minute of signing in means the API refuses this user, not an expired token: show access denied instead of looping through sign-in. */
function signedInRecently(): boolean {
  return Date.now() - Number(sessionStorage.getItem(SIGNED_IN_AT) ?? 0) < 60_000;
}

function SignedIn({ auth, children }: { auth: Auth; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [denied, setDenied] = useState(false);
  const api = useMemo(
    () =>
      new ApiClient({
        getToken: () => auth.accessToken(),
        getLanguage: () => i18n.language,
        onUnauthorized: () => {
          if (signedInRecently()) setDenied(true);
          else void auth.signIn();
        },
      }),
    [auth, i18n],
  );
  const me = useMeQuery(denied ? null : api);

  // The profile's language wins over the device default once known.
  const profileLng = me.data?.locale;
  useEffect(() => {
    if ((profileLng === 'en' || profileLng === 'ar') && profileLng !== i18n.language) {
      void i18n.changeLanguage(profileLng);
      applyDocumentLanguage(profileLng as Language);
      rememberLanguage(profileLng as Language);
    }
  }, [profileLng, i18n]);

  if (denied || (me.error instanceof ApiError && me.error.status === 401 && denied)) {
    return <FullPage title={t('auth.notProvisioned')} action={() => void auth.signOut()} actionLabel={t('auth.signOut')} />;
  }
  if (me.error && !(me.error instanceof ApiError && me.error.status === 401)) {
    return <FullPage title={t('errors.network')} action={() => void me.refetch()} actionLabel={t('app.retry')} />;
  }
  if (!me.data) return <FullPage busy title={t('auth.signingIn')} />;
  return (
    <SessionProvider api={api} auth={auth} me={me.data}>
      {children}
    </SessionProvider>
  );
}

function FullPage({ title, busy, action, actionLabel }: { title: string; busy?: boolean; action?: () => void; actionLabel?: string }) {
  const name = usePortalName();
  return (
    <Center mih="100dvh" p="lg" bg="var(--app-canvas)">
      <Stack align="center" gap="md" maw={420} ta="center">
        <Text fw={600} c="brand.8" size="sm" tt="uppercase" lts={1}>
          {name}
        </Text>
        {busy && <Loader size="sm" aria-hidden />}
        <Title order={1} size="h3" fw={500} role={busy ? 'status' : undefined}>
          {title}
        </Title>
        {action && actionLabel && <Button onClick={action}>{actionLabel}</Button>}
      </Stack>
    </Center>
  );
}
