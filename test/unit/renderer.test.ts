import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import type { FormSchema } from '../../src/platform/renderer/form-schema';
import { RendererService } from '../../src/platform/renderer/renderer.service';

const renderer = new RendererService(new FieldTypeRegistry());

const form = {
  fields: [
    { key: 'kind', type: 'select', label: { en: 'Kind', ar: 'النوع' }, required: true, options: [
      { value: 'laptop', label: { en: 'Laptop' } },
      { value: 'other', label: { en: 'Other' } },
    ] },
    { key: 'amount', type: 'number', label: { en: 'Amount' }, required: true, min: 0, max: 100000 },
    { key: 'justification', type: 'textarea', label: { en: 'Justification' }, requiredWhen: 'amount > 5000', maxLength: 500 },
    { key: 'otherText', type: 'text', label: { en: 'Describe' }, visibleWhen: "kind == 'other'", required: true },
    { key: 'neededBy', type: 'date', label: { en: 'Needed by' }, min: '2026-01-01' },
    { key: 'channel', type: 'text', label: { en: 'Channel' }, readOnly: true, default: 'portal' },
    { key: 'employeeId', type: 'text', label: { en: 'Employee id' }, pattern: 'E[0-9]{5}' },
  ],
};

function schema(): FormSchema {
  const r = renderer.validateSchema(form);
  expect(r.issues).toEqual([]);
  return r.schema!;
}

describe('Renderer: form definitions', () => {
  it('accepts a valid bilingual definition', () => {
    expect(schema().fields).toHaveLength(7);
  });

  it('reports every problem with a path', () => {
    const bad = {
      fields: [
        { key: 'a', type: 'number', label: { en: 'A' } },
        { key: 'a', type: 'nope', label: { en: 'A2' } },
        { key: 'b', type: 'select', label: { en: 'B' }, options: [] },
        { key: 'c', type: 'text', label: { en: 'C' }, visibleWhen: 'later == 1' },
        { key: 'd', type: 'text', label: { en: 'D' }, requiredWhen: 'a >' },
        { key: 'e', type: 'number', label: { en: 'E' }, default: 'x' },
        { key: 'f', type: 'text', label: { en: 'F' }, pattern: '(' },
        { key: 'g', type: 'text', label: { en: 'G' }, unknownSetting: 1 },
        { key: 'later', type: 'number', label: { en: 'L' } },
      ],
    };
    const paths = renderer.validateSchema(bad).issues.map((i) => i.path);
    expect(paths).toEqual(
      expect.arrayContaining(['fields.1.key', 'fields.1.type', 'fields.2.options', 'fields.3.visibleWhen', 'fields.4.requiredWhen', 'fields.5.default', 'fields.6.pattern', 'fields.7']),
    );
  });

  it('rejects a definition without an English label or with a reserved key', () => {
    expect(renderer.validateSchema({ fields: [{ key: 'x', type: 'text', label: { ar: 'س' } }] }).issues.length).toBeGreaterThan(0);
    expect(renderer.validateSchema({ fields: [{ key: 'in', type: 'text', label: { en: 'In' } }] }).issues[0]!.message).toContain('reserved');
  });
});

describe('Renderer: runtime', () => {
  it('resolves visibility and conditional required from current values', () => {
    const s = schema();
    const byKey = (data: Record<string, unknown>) => Object.fromEntries(renderer.resolve(s, data).map((f) => [f.key, f]));
    const low = byKey({ kind: 'laptop', amount: 100 });
    expect(low.otherText!.visible).toBe(false);
    expect(low.justification!.required).toBe(false);
    expect(low.channel!.value).toBe('portal');
    const high = byKey({ kind: 'other', amount: 9000 });
    expect(high.otherText).toMatchObject({ visible: true, required: true });
    expect(high.justification!.required).toBe(true);
  });

  it('accepts a valid submission, drops hidden values and fills read-only defaults', () => {
    const r = renderer.validateSubmission(schema(), { kind: 'laptop', amount: 1200, otherText: 'ignored because hidden', employeeId: 'E12345' });
    // otherText is hidden: a value sent for a hidden field is dropped, not stored.
    expect(r).toEqual({ ok: true, data: { kind: 'laptop', amount: 1200, channel: 'portal', employeeId: 'E12345' } });
  });

  it('returns field errors for missing, wrong, unknown and read-only values', () => {
    const r = renderer.validateSubmission(schema(), {
      kind: 'other', amount: 9000, neededBy: '2025-12-31', channel: 'email', employeeId: 'X1', hacker: true,
    });
    expect(r.ok).toBe(false);
    const errs = r.ok ? [] : r.errors.map((e) => `${e.field}:${e.code}`);
    expect(errs.sort()).toEqual(['channel:read_only', 'employeeId:invalid', 'hacker:unknown_field', 'justification:required', 'neededBy:invalid', 'otherText:required']);
  });

  it('lets drafts be incomplete but never wrong', () => {
    expect(renderer.validateSubmission(schema(), { kind: 'laptop' }, 'draft')).toEqual({ ok: true, data: { kind: 'laptop', channel: 'portal' } });
    expect(renderer.validateSubmission(schema(), { amount: -1 }, 'draft').ok).toBe(false);
  });

  it('rejects patterns applied to oversized input before matching', () => {
    const r = renderer.validateSubmission(schema(), { kind: 'laptop', amount: 1, employeeId: 'E'.repeat(5000) });
    expect(r.ok).toBe(false);
  });

  it('accepts new field types through the registry', () => {
    const types = new FieldTypeRegistry();
    types.register({ type: 'iban', config: z.object({}).strict(), value: () => z.string().regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/) });
    expect(() => types.register({ type: 'text', config: z.object({}), value: () => z.string() })).toThrow('already registered');
    const r = new RendererService(types);
    const s = r.validateSchema({ fields: [{ key: 'iban', type: 'iban', label: { en: 'IBAN' }, required: true }] }).schema!;
    expect(r.validateSubmission(s, { iban: 'SA0380000000608010167519' }).ok).toBe(true);
    expect(r.validateSubmission(s, { iban: 'nope' }).ok).toBe(false);
  });
});
