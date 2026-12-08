#!/usr/bin/env node
// CI check: code in src/<area>/<name>/ may only reference tables it owns or the
// common tables listed in db/table-ownership.json. Complements dependency-cruiser,
// which checks imports but cannot see SQL strings.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(path.join(root, 'db/table-ownership.json'), 'utf8'));
const common = new Set(config.common);
const ownerOf = new Map();
for (const [area, tables] of Object.entries(config.owners)) {
  for (const t of tables) {
    if (ownerOf.has(t)) throw new Error(`Table ${t} has two owners`);
    ownerOf.set(t, area);
  }
}

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) yield p;
  }
}

const violations = [];
// app.<identifier> not followed by "(" (function calls are fine: grants control them).
const ref = /(?<!['"])\bapp\.([a-z_][a-z0-9_]*)\b(?!\s*\()/g;
for await (const file of walk(path.join(root, 'src'))) {
  const rel = path.relative(path.join(root, 'src'), file).split(path.sep);
  const area = rel[0] === 'platform' || rel[0] === 'modules' ? `${rel[0]}/${rel[1]}` : null;
  if (!area) continue;
  const text = await readFile(file, 'utf8');
  for (const m of text.matchAll(ref)) {
    const table = m[1];
    if (common.has(table)) continue;
    const owner = ownerOf.get(table);
    if (owner === area) continue;
    const line = text.slice(0, m.index).split('\n').length;
    violations.push(`${path.relative(root, file)}:${line} references app.${table} (owner: ${owner ?? 'none declared'})`);
  }
}

if (violations.length) {
  console.error(`Table ownership violations:\n  ${violations.join('\n  ')}`);
  process.exit(1);
}
console.log('Table ownership check passed.');
