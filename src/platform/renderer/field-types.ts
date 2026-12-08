import { Injectable } from '@nestjs/common';
import { z } from 'zod';

/** Bilingual text: English is required as the fallback, Arabic is optional. */
export const localizedText = z.object({ en: z.string().min(1).max(500), ar: z.string().min(1).max(500).optional() }).strict();
export type LocalizedText = z.infer<typeof localizedText>;

/**
 * A field type: how its type-specific settings are validated and how a value
 * of that type is validated. Adding a type is registering one definition; the
 * Renderer and the Studio read the same registry, so nothing else changes.
 */
export interface FieldTypeDefinition<C = unknown> {
  readonly type: string;
  /** Type-specific settings allowed on the field (options, min, max...). Must be strict. */
  readonly config: z.ZodType<C>;
  /** Schema of a submitted value, built from the field settings. */
  value(config: C): z.ZodType<unknown>;
}

const optionList = z
  .array(z.object({ value: z.string().min(1).max(100), label: localizedText }).strict())
  .min(1)
  .max(500)
  .refine((o) => new Set(o.map((x) => x.value)).size === o.length, 'option values must be unique');

const MAX_PATTERN = 200;
const safePattern = z
  .string()
  .max(MAX_PATTERN)
  .refine((p) => {
    try {
      new RegExp(p, 'u');
      return true;
    } catch {
      return false;
    }
  }, 'pattern is not a valid regular expression');

const textConfig = z
  .object({ minLength: z.number().int().min(0).optional(), maxLength: z.number().int().min(1).max(4000).optional(), pattern: safePattern.optional() })
  .strict();
const textValue = (limit: number) => (c: z.infer<typeof textConfig>) => {
  let s = z.string().trim().max(c.maxLength ?? limit);
  if (c.minLength !== undefined) s = s.min(c.minLength);
  // Value length is bounded above, so a user pattern cannot run on unbounded input.
  if (c.pattern) s = s.regex(new RegExp(`^(?:${c.pattern})$`, 'u'), 'value does not match the required format');
  return s;
};

const numberConfig = z.object({ min: z.number().optional(), max: z.number().optional(), integer: z.boolean().optional() }).strict();
const dateConfig = z.object({ min: z.iso.date().optional(), max: z.iso.date().optional() }).strict();
const selectConfig = z.object({ options: optionList }).strict();
const multiConfig = z.object({ options: optionList, maxItems: z.number().int().min(1).optional() }).strict();
const empty = z.object({}).strict();
const attachmentConfig = z.object({ maxFiles: z.number().int().min(1).max(20).optional() }).strict();

/** Erases the settings type so definitions of different types can share one registry. */
export function defineFieldType<C>(def: FieldTypeDefinition<C>): FieldTypeDefinition<unknown> {
  return def as unknown as FieldTypeDefinition<unknown>;
}

export const BUILTIN_FIELD_TYPES: FieldTypeDefinition<unknown>[] = [
  defineFieldType({ type: 'text', config: textConfig, value: textValue(1000) }),
  defineFieldType({ type: 'textarea', config: textConfig, value: textValue(4000) }),
  defineFieldType({ type: 'email', config: empty, value: () => z.email().max(320) }),
  defineFieldType({
    type: 'number',
    config: numberConfig,
    value: (c: z.infer<typeof numberConfig>) => {
      let n = z.number().finite();
      if (c.integer) n = n.int();
      if (c.min !== undefined) n = n.min(c.min);
      if (c.max !== undefined) n = n.max(c.max);
      return n;
    },
  }),
  defineFieldType({
    type: 'date',
    config: dateConfig,
    value: (c: z.infer<typeof dateConfig>) =>
      z.iso
        .date()
        .refine((d) => c.min === undefined || d >= c.min, `date must be on or after ${c.min}`)
        .refine((d) => c.max === undefined || d <= c.max, `date must be on or before ${c.max}`),
  }),
  defineFieldType({ type: 'boolean', config: empty, value: () => z.boolean() }),
  defineFieldType({
    type: 'select',
    config: selectConfig,
    value: (c: z.infer<typeof selectConfig>) => z.enum(c.options.map((o) => o.value) as [string, ...string[]]),
  }),
  defineFieldType({
    type: 'multiselect',
    config: multiConfig,
    value: (c: z.infer<typeof multiConfig>) =>
      z
        .array(z.enum(c.options.map((o) => o.value) as [string, ...string[]]))
        .max(c.maxItems ?? c.options.length)
        .refine((v) => new Set(v).size === v.length, 'values must be unique'),
  }),
  // A user reference. Existence and visibility are checked by the caller that persists it.
  defineFieldType({ type: 'user', config: empty, value: () => z.uuid() }),
  // Files of the request (attachment service ids). That they belong to the request and passed
  // the virus scan is checked by the task type on submit, where the attachments are known.
  defineFieldType({
    type: 'attachment',
    config: attachmentConfig,
    value: (c: z.infer<typeof attachmentConfig>) =>
      z
        .array(z.uuid())
        .min(1)
        .max(c.maxFiles ?? 10)
        .refine((v) => new Set(v).size === v.length, 'files must be unique'),
  }),
];

@Injectable()
export class FieldTypeRegistry {
  private readonly types = new Map<string, FieldTypeDefinition<unknown>>();

  constructor() {
    for (const t of BUILTIN_FIELD_TYPES) this.register(t);
  }

  register(def: FieldTypeDefinition<unknown>): void {
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(def.type)) throw new Error(`Invalid field type name: ${def.type}`);
    if (this.types.has(def.type)) throw new Error(`Field type already registered: ${def.type}`);
    this.types.set(def.type, def);
  }

  get(type: string): FieldTypeDefinition<unknown> | undefined {
    return this.types.get(type);
  }

  list(): string[] {
    return [...this.types.keys()].sort();
  }
}
