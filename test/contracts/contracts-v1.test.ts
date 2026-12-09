// Shared contracts v1 (Phase 5 freeze). This test pins what modules and outside
// systems may rely on: the HTTP routes under /api/v1, the event types on the outbox,
// the names each area exports through its public-api, and the Studio package format.
// Removing or renaming anything here is a breaking change: add a v2 next to it
// instead (docs/contracts-v1.md). Adding something is fine: run with
// UPDATE_CONTRACTS=1 to record it, and review the diff of contracts/v1.json.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const file = path.join(root, 'contracts/v1.json');

function walk(dir: string, pick: (f: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, pick, out);
    else if (pick(p)) out.push(p);
  }
  return out;
}

function routes(): string[] {
  const out = new Set<string>();
  for (const f of walk(path.join(root, 'src'), (p) => p.endsWith('.controller.ts'))) {
    let base = '';
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      const c = /@Controller\((?:'([^']*)')?\)/.exec(line);
      if (c) base = c[1] ?? '';
      const m = /@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?\)/.exec(line);
      if (m) out.add(`${m[1].toUpperCase()} /api/v1/${[base, m[2] ?? ''].filter(Boolean).join('/')}`);
    }
  }
  return [...out].sort();
}

function events(): string[] {
  const files = [
    ...walk(path.join(root, 'src'), (p) => p.endsWith('.ts')),
    ...walk(path.join(root, 'db/migrations'), (p) => p.endsWith('.sql')),
  ];
  const out = new Set<string>();
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(/'([a-z_]+\.[a-z_]+\.v\d+)'/g)) out.add(m[1]);
  }
  return [...out].sort();
}

async function publicApis(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const files = walk(path.join(root, 'src'), (p) => p.endsWith('public-api.ts')).sort();
  for (const f of files) {
    const mod = (await import(f)) as Record<string, unknown>;
    out[path.relative(root, path.dirname(f))] = Object.keys(mod).sort();
  }
  return out;
}

describe('shared contracts v1', () => {
  it('keeps every v1 route, event, public export and the package format', async () => {
    const { PACKAGE_FORMAT } = await import('../../src/platform/studio/public-api');
    const current = { routes: routes(), events: events(), publicApis: await publicApis(), studioPackage: { format: PACKAGE_FORMAT, formatVersion: 1 } };
    if (process.env.UPDATE_CONTRACTS) writeFileSync(file, JSON.stringify(current, null, 2) + '\n');
    const declared = JSON.parse(readFileSync(file, 'utf8')) as typeof current;

    const missing = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
    expect(missing(declared.routes, current.routes), 'v1 routes removed').toEqual([]);
    expect(missing(declared.events, current.events), 'v1 events removed').toEqual([]);
    for (const [area, names] of Object.entries(declared.publicApis)) {
      expect(missing(names, current.publicApis[area] ?? []), `exports removed from ${area}`).toEqual([]);
    }
    expect(current.studioPackage).toEqual(declared.studioPackage);
    // Additions must be recorded too, so the declared surface stays the real one.
    expect(current, 'new contract surface: run with UPDATE_CONTRACTS=1 and review contracts/v1.json').toEqual(declared);
  });
});
