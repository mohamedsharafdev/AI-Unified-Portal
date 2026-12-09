#!/usr/bin/env node
// HTTP load test against a running portal stack (scripts/dev/portal-stack.sh).
// Signs in each demo user through the test IdP (authorization code + PKCE, as the
// browser does), then runs virtual users that do what employees and approvers do:
// open Home (catalog, my open requests, counters), open the inbox, search, open a
// request, and now and then submit a leave request. Reports throughput, latency
// percentiles and errors per endpoint, as Markdown.
//
//   NODE_TLS_REJECT_UNAUTHORIZED=0 node scripts/perf/load-test.mjs --api http://localhost:3000 --idp https://localhost:8443 \
//     --tenant demo --vus 20 --seconds 60 [--write-share 0.05] [--out docs/perf/load-test.md]
/* global fetch, URLSearchParams, performance */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values: o } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://localhost:3000' },
    idp: { type: 'string', default: 'https://localhost:8443' },
    web: { type: 'string', default: 'http://localhost:5173' },
    tenant: { type: 'string', default: 'demo' },
    vus: { type: 'string', default: '20' },
    seconds: { type: 'string', default: '60' },
    'write-share': { type: 'string', default: '0.05' },
    out: { type: 'string' },
  },
});
// The test IdP uses a self-signed certificate: run with NODE_TLS_REJECT_UNAUTHORIZED=0 (development only).

const b64url = (b) => Buffer.from(b).toString('base64url');
const users = JSON.parse(readFileSync(path.join(root, 'web/e2e/support/users.json'), 'utf8')).filter((u) => u.portal !== false);
const api = `${o.api}/api/v1`;

async function signIn(user, cfg) {
  const verifier = b64url(randomBytes(32));
  const form = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: `${o.web}/auth/callback`,
    response_type: 'code',
    scope: cfg.scope,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    state: 'load',
    nonce: b64url(randomBytes(8)),
    oid: user.oid,
  });
  const r = await fetch(`${cfg.authority}/authorize`, { method: 'POST', body: form, redirect: 'manual' });
  const code = new URL(r.headers.get('location')).searchParams.get('code');
  const t = await fetch(`${cfg.authority}/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: cfg.clientId, redirect_uri: `${o.web}/auth/callback` }),
  });
  const tok = await t.json();
  if (!tok.access_token) throw new Error(`sign-in failed for ${user.name}`);
  return tok.access_token;
}

const stats = new Map();
/** The last error answer per endpoint, for the report. */
const samples = new Map();
function record(name, ms, ok) {
  let s = stats.get(name);
  if (!s) stats.set(name, (s = { times: [], errors: 0 }));
  s.times.push(ms);
  if (!ok) s.errors++;
}

async function call(name, token, method, p, body) {
  const t0 = performance.now();
  let ok;
  let data;
  try {
    const r = await fetch(api + p, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    data = r.status === 204 ? null : await r.json().catch(() => null);
    ok = r.ok;
    if (!ok) samples.set(name, `${r.status} ${data?.code ?? ''} ${data?.message ?? ''}`.trim());
  } catch {
    ok = false;
  }
  record(name, performance.now() - t0, ok);
  return data;
}

const WORDS = ['leave', 'laptop', 'access', 'إجازة', 'job', 'fish'];
async function vu(token, until, writeShare, i) {
  let n = 0;
  while (Date.now() < until) {
    n++;
    await Promise.all([
      call('GET /catalog/services', token, 'GET', '/catalog/services'),
      call('GET /tasks/mine (Home)', token, 'GET', '/tasks/mine?filter=open&limit=5'),
      call('GET /tasks/counters', token, 'GET', '/tasks/counters'),
    ]);
    await call('GET /workflows/inbox', token, 'GET', '/workflows/inbox?limit=50');
    const mine = await call('GET /tasks/mine (list)', token, 'GET', '/tasks/mine?filter=open&limit=50');
    const first = mine?.items?.[0];
    if (first) await call('GET /tasks/:id', token, 'GET', `/tasks/${first.id}`);
    await call('GET /search', token, 'GET', `/search?q=${encodeURIComponent(WORDS[(i + n) % WORDS.length])}`);
    if (Math.random() < writeShare) {
      const d = new Date(Date.now() + (400 + ((i * 37 + n) % 300)) * 86_400_000).toISOString().slice(0, 10);
      await call('POST request (annual leave)', token, 'POST', '/catalog/services/annual-leave/requests', { formData: { firstDay: d, lastDay: d } });
    }
  }
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const fmt = (n) => n.toFixed(1);

const cfg = await (await fetch(`${api}/public/login-config?tenant=${o.tenant}`)).json();
const tokens = [];
// Only people with a manager can submit leave (the first stage goes to the manager).
const canWrite = [];
for (const u of users) {
  tokens.push(await signIn(u, cfg));
  canWrite.push(Boolean(u.manager));
}
const vus = Number(o.vus);
const seconds = Number(o.seconds);
// Warm-up: one pass per user, not measured.
await Promise.all(tokens.map((t, i) => vu(t, Date.now() + 1, 0, i)));
stats.clear();
const started = Date.now();
await Promise.all(Array.from({ length: vus }, (_, i) => vu(tokens[i % tokens.length], started + seconds * 1000, canWrite[i % tokens.length] ? Number(o['write-share']) : 0, i)));
const elapsed = (Date.now() - started) / 1000;

let total = 0;
let errors = 0;
const rows = [...stats.entries()].map(([name, s]) => {
  const t = [...s.times].sort((a, b) => a - b);
  total += t.length;
  errors += s.errors;
  return `| ${name} | ${t.length} | ${fmt(t.length / elapsed)} | ${fmt(pct(t, 50))} | ${fmt(pct(t, 95))} | ${fmt(pct(t, 99))} | ${fmt(t[t.length - 1])} | ${s.errors} |`;
});
const report = [
  `Load test: ${vus} virtual users (${tokens.length} signed-in people) for ${seconds} s against ${o.api}, ${new Date().toISOString()}.`,
  `Each virtual user loops without think time: Home (catalog, open requests, counters in parallel), inbox, my requests, one request, a search; ${Number(o['write-share']) * 100}% of loops of people with a manager also submit a leave request (the worker then runs the approval, notifications and SLA timers).`,
  '',
  `**${total} requests, ${fmt(total / elapsed)} per second, ${errors} errors (${fmt((100 * errors) / Math.max(total, 1))}%).**`,
  '',
  '| Endpoint | Requests | Per second | p50 ms | p95 ms | p99 ms | Max ms | Errors |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...rows,
  '',
  ...(samples.size ? ['Last error answer per endpoint:', '', ...[...samples].map(([k, v]) => `- ${k}: ${v}`), ''] : []),
].join('\n');
console.log(report);
if (o.out) writeFileSync(o.out, report);
