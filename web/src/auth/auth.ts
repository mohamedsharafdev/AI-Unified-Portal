import { InMemoryWebStorage, type User, UserManager, WebStorageStateStore } from 'oidc-client-ts';

export interface LoginConfig {
  tenantName: string;
  authority: string;
  clientId: string;
  scope: string;
}

const RETURN_KEY = 'portal.returnTo';
export const CALLBACK_PATH = '/auth/callback';

/**
 * OIDC sign-in with the tenant's own IdP (Entra ID): authorization code with
 * PKCE, no client secret in the browser. Tokens are held in memory only, never
 * in localStorage, so a script injected into the page cannot read a stored
 * token later; after a full reload the user is sent through the IdP again,
 * which signs them in without a prompt while their IdP session lasts. Refresh
 * tokens (offline_access) renew the access token in the background.
 */
export class Auth {
  readonly manager: UserManager;

  constructor(readonly config: LoginConfig) {
    const origin = window.location.origin;
    this.manager = new UserManager({
      authority: config.authority,
      client_id: config.clientId,
      redirect_uri: origin + CALLBACK_PATH,
      post_logout_redirect_uri: origin + '/',
      response_type: 'code',
      scope: ['openid', 'profile', 'email', 'offline_access', config.scope].join(' '),
      userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
      // Only the short-lived PKCE state of an in-flight redirect is in sessionStorage.
      stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
      automaticSilentRenew: true,
      loadUserInfo: false,
    });
  }

  async signIn(returnTo = window.location.pathname + window.location.search): Promise<void> {
    sessionStorage.setItem(RETURN_KEY, safePath(returnTo));
    await this.manager.signinRedirect();
  }

  /** Completes the redirect; returns the in-app path to go back to. */
  async completeSignIn(): Promise<string> {
    await this.manager.signinRedirectCallback();
    const to = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return safePath(to ?? '/');
  }

  async user(): Promise<User | null> {
    const u = await this.manager.getUser();
    return u && !u.expired ? u : null;
  }

  async accessToken(): Promise<string | null> {
    return (await this.user())?.access_token ?? null;
  }

  async signOut(): Promise<void> {
    const u = await this.manager.getUser();
    await this.manager.removeUser();
    await this.manager.signoutRedirect({ id_token_hint: u?.id_token });
  }
}

/** Only same-origin absolute paths; anything else (//evil, https://...) becomes "/". */
export function safePath(p: string): string {
  return p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\') && p !== CALLBACK_PATH ? p : '/';
}
