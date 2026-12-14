#!/usr/bin/env node
/**
 * A small OpenID Connect provider for local development and the browser gate
 * test ONLY. It stands in for the tenant's Entra ID: authorization code flow
 * with PKCE (S256), refresh tokens, RS256-signed tokens shaped like Entra v2
 * access tokens (oid, name, preferred_username, email, groups). Users come
 * from a JSON file; the sign-in page lists them, as a test needs no passwords.
 *
 * It also stands in for Microsoft Graph (the directory the portal syncs people,
 * managers, departments and groups from): client credentials grant for the
 * portal's directory app, then GET /v1.0/users?$expand=manager and
 * GET /v1.0/groups?$expand=members, in Graph's shapes. People marked
 * "portal": false in the users file exist only here until an admin adds them.
 *
 * And it stands in for the Teams notification bot: POST /teams/messages
 * stores what Teams would show; GET /teams lists it (newest first).
 *
 * Never deploy this. It serves HTTPS with a self-signed certificate because
 * tenant_idp only accepts https issuers.
 *
 *   node e2e/support/test-idp.mjs --port 8443 --users e2e/support/users.json \
 *     --cert .tmp/idp-cert.pem --key .tmp/idp-key.pem --audience api://unified-portal
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '8443' },
    users: { type: 'string', default: 'e2e/support/users.json' },
    cert: { type: 'string' },
    key: { type: 'string' },
    audience: { type: 'string', default: 'api://unified-portal' },
    'client-id': { type: 'string', default: 'portal-local' },
    groups: { type: 'string' },
    'directory-client-id': { type: 'string', default: 'portal-directory' },
    'directory-secret': { type: 'string', default: 'dev-directory-secret' },
  },
});

const issuer = `https://localhost:${args.port}`;
const users = JSON.parse(readFileSync(args.users, 'utf8'));
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-1', alg: 'RS256', use: 'sig' };
// Directory groups (id -> name); by default next to the users file.
const groupNames = JSON.parse(readFileSync(args.groups ?? path.join(path.dirname(args.users), 'directory-groups.json'), 'utf8'));
const directoryTokens = new Set();
const teamsMessages = []; // { at, recipient, title, text }
const codes = new Map(); // code -> { user, clientId, redirectUri, challenge, nonce, scope, exp }
const refreshTokens = new Map(); // token -> { user, clientId, scope }

const b64url = (buf) => buf.toString('base64url');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function tokens(user, clientId, scope, nonce) {
  const now = Math.floor(Date.now() / 1000);
  const common = { oid: user.oid, name: user.name, preferred_username: user.email, email: user.email, tid: 'test-tenant' };
  const access = await new SignJWT({ ...common, ...(user.claims ?? {}), groups: user.groups ?? [], scp: 'access_as_user', azp: clientId })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(args.audience)
    .setSubject(user.oid)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .setJti(randomUUID())
    .sign(privateKey);
  const id = await new SignJWT({ ...common, ...(nonce ? { nonce } : {}) })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(clientId)
    .setSubject(user.oid)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
  const refresh = b64url(randomBytes(32));
  refreshTokens.set(refresh, { user, clientId, scope });
  return { token_type: 'Bearer', access_token: access, id_token: id, refresh_token: refresh, expires_in: 3600, scope };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json' });

async function readForm(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
}

const server = createServer({ cert: readFileSync(args.cert), key: readFileSync(args.key) }, async (req, res) => {
  const url = new URL(req.url, issuer);
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
        end_session_endpoint: `${issuer}/logout`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.pathname === '/keys') return json(res, 200, { keys: [jwk] });
    if (url.pathname === '/authorize' && req.method === 'GET') {
      const p = url.searchParams;
      if (p.get('client_id') !== args['client-id'] || p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256') {
        return send(res, 400, 'invalid authorization request');
      }
      const hidden = [...p.entries()].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
      const buttons = users
        .map((u) => `<button name="oid" value="${esc(u.oid)}" data-email="${esc(u.email)}">${esc(u.name)}<small>${esc(u.email)}</small></button>`)
        .join('');
      return send(
        res,
        200,
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Test identity provider</title>
<style>body{font:15px system-ui;margin:0;display:grid;place-items:center;min-height:100vh;background:#f3f1ec}main{background:#fff;padding:24px;border-radius:10px;width:min(360px,90vw)}h1{font-size:18px}button{display:block;width:100%;text-align:start;margin:8px 0;padding:10px 12px;border:1px solid #d6d2c7;border-radius:6px;background:#fff;font:inherit;cursor:pointer}small{display:block;color:#6b6659}</style>
<main><h1>Test identity provider</h1><p>Development and tests only. Choose a user:</p><form method="post" action="/authorize">${hidden}${buttons}</form></main></html>`,
        { 'Content-Type': 'text/html; charset=utf-8' },
      );
    }
    if (url.pathname === '/authorize' && req.method === 'POST') {
      const f = await readForm(req);
      const user = users.find((u) => u.oid === f.get('oid'));
      if (!user) return send(res, 400, 'unknown user');
      const code = b64url(randomBytes(24));
      codes.set(code, {
        user,
        clientId: f.get('client_id'),
        redirectUri: f.get('redirect_uri'),
        challenge: f.get('code_challenge'),
        nonce: f.get('nonce'),
        scope: f.get('scope') ?? 'openid',
        exp: Date.now() + 60_000,
      });
      const to = new URL(f.get('redirect_uri'));
      to.searchParams.set('code', code);
      if (f.get('state')) to.searchParams.set('state', f.get('state'));
      return send(res, 302, '', { Location: to.toString() });
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const f = await readForm(req);
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const verifier = f.get('code_verifier') ?? '';
        const ok =
          c &&
          c.exp > Date.now() &&
          c.clientId === f.get('client_id') &&
          c.redirectUri === f.get('redirect_uri') &&
          b64url(createHash('sha256').update(verifier).digest()) === c.challenge;
        if (!ok) return json(res, 400, { error: 'invalid_grant' });
        return json(res, 200, await tokens(c.user, c.clientId, c.scope, c.nonce));
      }
      if (f.get('grant_type') === 'refresh_token') {
        const r = refreshTokens.get(f.get('refresh_token') ?? '');
        if (!r || r.clientId !== f.get('client_id')) return json(res, 400, { error: 'invalid_grant' });
        refreshTokens.delete(f.get('refresh_token'));
        return json(res, 200, await tokens(r.user, r.clientId, r.scope));
      }
      if (f.get('grant_type') === 'client_credentials') {
        if (f.get('client_id') !== args['directory-client-id'] || f.get('client_secret') !== args['directory-secret']) {
          return json(res, 401, { error: 'invalid_client' });
        }
        const token = b64url(randomBytes(32));
        directoryTokens.add(token);
        return json(res, 200, { token_type: 'Bearer', access_token: token, expires_in: 3600 });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    // Graph photos: /users/{id}/photos/96x96/$value, from the photos folder next to this file.
    const photo = url.pathname.match(/^\/v1\.0\/users\/([^/]+)\/photos\/96x96\/\$value$/);
    if (photo) {
      const auth = req.headers.authorization ?? '';
      if (!directoryTokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: { code: 'InvalidAuthenticationToken' } });
      const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'photos', `${path.basename(decodeURIComponent(photo[1]))}.jpg`);
      if (!existsSync(file)) return json(res, 404, { error: { code: 'ImageNotFound' } });
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(readFileSync(file));
    }
    if (url.pathname === '/v1.0/users' || url.pathname === '/v1.0/groups') {
      const auth = req.headers.authorization ?? '';
      if (!directoryTokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: { code: 'InvalidAuthenticationToken' } });
      if (url.pathname === '/v1.0/users') {
        return json(res, 200, {
          value: users.map((u) => ({
            id: u.oid,
            displayName: u.name,
            mail: u.email,
            userPrincipalName: u.email,
            department: u.claims?.department ?? null,
            jobTitle: u.claims?.jobtitle ?? null,
            employeeId: u.claims?.employeeid ?? null,
            officeLocation: u.claims?.office_location ?? null,
            accountEnabled: u.enabled !== false,
            manager: u.manager ? { id: u.manager } : null,
            // Other Graph attributes (mobilePhone, employeeType, onPremisesExtensionAttributes...) for profile fields.
            ...(u.directory ?? {}),
          })),
        });
      }
      return json(res, 200, {
        value: Object.entries(groupNames).map(([id, displayName]) => ({
          id,
          displayName,
          members: users.filter((u) => (u.groups ?? []).includes(id)).map((u) => ({ '@odata.type': '#microsoft.graph.user', id: u.oid })),
        })),
      });
    }
    if (url.pathname === '/teams/messages' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const m = JSON.parse(raw);
      teamsMessages.unshift({ at: new Date().toISOString(), recipient: String(m.recipient ?? ''), title: m.title ?? null, text: String(m.text ?? '') });
      teamsMessages.length = Math.min(teamsMessages.length, 500);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/teams/messages' && req.method === 'GET') return json(res, 200, teamsMessages);
    if (url.pathname === '/teams') {
      const nameOf = (oid) => users.find((u) => u.oid === oid)?.name ?? oid;
      const items = teamsMessages
        .map((m) => `<li><b>${esc(nameOf(m.recipient))}</b> <small>${esc(m.at)}</small><p dir="auto">${esc(m.text)}</p></li>`)
        .join('');
      return send(
        res,
        200,
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Teams messages (test)</title>
<style>body{font:15px system-ui;margin:24px;background:#f3f1ec}ul{list-style:none;padding:0}li{background:#fff;padding:12px;border-radius:8px;margin:8px 0}small{color:#6b6659}</style>
<h1>Teams messages (test stand-in)</h1><p>What the portal sent to Microsoft Teams, newest first. Reload to update.</p><ul>${items || '<li>No messages yet</li>'}</ul></html>`,
        { 'Content-Type': 'text/html; charset=utf-8' },
      );
    }
    if (url.pathname === '/logout') {
      const to = url.searchParams.get('post_logout_redirect_uri');
      return to ? send(res, 302, '', { Location: to }) : send(res, 200, 'Signed out');
    }
    send(res, 404, 'not found');
  } catch (e) {
    console.error(e);
    send(res, 500, 'error');
  }
});

server.listen(Number(args.port), () => console.log(`test IdP listening on ${issuer} (client ${args['client-id']}, audience ${args.audience})`));
