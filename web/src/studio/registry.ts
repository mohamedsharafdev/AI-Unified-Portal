import type { ComponentType } from 'react';
import type { FieldSpec } from '../api/types';

/**
 * Where modules plug their own editors into the Studio. The Studio itself knows
 * forms, workflows, services, change requests, roles and audit; anything a module
 * adds (its service settings, later its lists and states) registers here, so each
 * module stays separately customisable and the Studio needs no change for a new one.
 */
export interface TypeSettingsEditorProps {
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  /** Fields of the service's form (for conditions). */
  fields: FieldSpec[];
}

export interface StudioModule {
  appCode: string;
  /** Editor for a task class's service settings (service_version.type_settings), by class. */
  typeSettings?: Record<string, { titleKey: string; Editor: ComponentType<TypeSettingsEditorProps> }>;
}

const modules = new Map<string, StudioModule>();

export function registerStudioModule(m: StudioModule): void {
  modules.set(m.appCode, m);
}

export function typeSettingsEditor(sysClassName: string) {
  for (const m of modules.values()) {
    const e = m.typeSettings?.[sysClassName];
    if (e) return e;
  }
  return undefined;
}
