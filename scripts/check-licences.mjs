#!/usr/bin/env node
// CI check: production dependencies must use an approved licence. Copyleft
// licences (GPL, AGPL, LGPL, SSPL, EUPL) and unknown licences fail the build.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'MIT-0']);

const tree = JSON.parse(execFileSync('npm', ['ls', '--omit=dev', '--all', '--json', '--long'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const seen = new Map();
const visit = (deps) => {
  for (const [name, info] of Object.entries(deps ?? {})) {
    if (!info.path || seen.has(`${name}@${info.version}`)) continue;
    const pkg = JSON.parse(readFileSync(path.join(info.path, 'package.json'), 'utf8'));
    const lic = typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? (pkg.licenses?.[0]?.type ?? 'UNKNOWN'));
    seen.set(`${name}@${info.version}`, lic);
    visit(info.dependencies);
  }
};
visit(tree.dependencies);

const ok = (expr) => {
  const cleaned = expr.replace(/[()]/g, '');
  if (/ OR /.test(cleaned)) return cleaned.split(' OR ').some((p) => ok(p.trim()));
  if (/ AND /.test(cleaned)) return cleaned.split(' AND ').every((p) => ok(p.trim()));
  return ALLOWED.has(cleaned.trim());
};
const bad = [...seen].filter(([, lic]) => !ok(lic));
const summary = {};
for (const [, lic] of seen) summary[lic] = (summary[lic] ?? 0) + 1;
console.log(`Production dependencies: ${seen.size}. Licences: ${JSON.stringify(summary)}`);
if (bad.length) {
  console.error(`Disallowed or unknown licences:\n  ${bad.map(([p, l]) => `${p}: ${l}`).join('\n  ')}`);
  process.exit(1);
}
