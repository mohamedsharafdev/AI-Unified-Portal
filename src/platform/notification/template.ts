/**
 * Logic-less templates: {{ path.to.value }} only. No loops, no code, no
 * helpers. Values are HTML-escaped for email bodies and plain for text channels.
 */
const TOKEN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\s*\}\}/g;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function lookup(vars: Record<string, unknown>, path: string): string {
  let cur: unknown = vars;
  for (const seg of path.split('.')) {
    if (FORBIDDEN.has(seg) || cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, seg)) return '';
    cur = (cur as Record<string, unknown>)[seg];
  }
  if (cur === null || cur === undefined) return '';
  if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean') return String(cur);
  if (cur instanceof Date) return cur.toISOString();
  return '';
}

export function render(template: string, vars: Record<string, unknown>, mode: 'html' | 'text'): string {
  return template.replace(TOKEN, (_, path: string) => {
    const v = lookup(vars, path);
    return mode === 'html' ? escapeHtml(v) : v.replace(/[\r\n]+/g, ' ');
  });
}

/** Variables a template uses, for validation against what an event provides. */
export function variablesOf(template: string): string[] {
  return [...template.matchAll(TOKEN)].map((m) => m[1]!);
}
