import { Injectable } from '@nestjs/common';

export interface TypeSettingsIssue {
  path: string;
  message: string;
}

/**
 * Per-type service settings (service_version.type_settings). A task type module
 * registers one validator for its class; the catalog calls it on save and
 * publish. Classes without a validator accept only an empty object, so a
 * setting can never be stored that no code reads.
 */
export interface TypeSettingsValidator {
  readonly sysClassName: string;
  validate(settings: unknown): { settings?: Record<string, unknown>; issues: TypeSettingsIssue[] };
  /** Settings that name form fields: issues when a field is missing or of the wrong type. */
  checkAgainstForm?(settings: Record<string, unknown>, fields: { key: string; type: string }[]): TypeSettingsIssue[];
  /** For the Studio test run: what the type will do once a request with these answers is approved. */
  describeOutcome?(settings: Record<string, unknown>, formData: Record<string, unknown>): { key: string; title: { en: string; ar?: string } }[];
}

@Injectable()
export class TypeSettingsRegistry {
  private readonly validators = new Map<string, TypeSettingsValidator>();

  register(v: TypeSettingsValidator): void {
    if (this.validators.has(v.sysClassName)) throw new Error(`Type settings validator already registered: ${v.sysClassName}`);
    this.validators.set(v.sysClassName, v);
  }

  describeOutcome(sysClassName: string, settings: Record<string, unknown>, formData: Record<string, unknown>): { key: string; title: { en: string; ar?: string } }[] {
    return this.validators.get(sysClassName)?.describeOutcome?.(settings, formData) ?? [];
  }

  checkAgainstForm(sysClassName: string, settings: Record<string, unknown>, fields: { key: string; type: string }[]): TypeSettingsIssue[] {
    return this.validators.get(sysClassName)?.checkAgainstForm?.(settings, fields) ?? [];
  }

  validate(sysClassName: string, settings: unknown): { settings?: Record<string, unknown>; issues: TypeSettingsIssue[] } {
    const v = this.validators.get(sysClassName);
    if (v) return v.validate(settings ?? {});
    const empty = settings === undefined || (typeof settings === 'object' && settings !== null && !Array.isArray(settings) && Object.keys(settings).length === 0);
    return empty ? { settings: {}, issues: [] } : { issues: [{ path: 'typeSettings', message: `requests of type ${sysClassName} take no type settings` }] };
  }
}
