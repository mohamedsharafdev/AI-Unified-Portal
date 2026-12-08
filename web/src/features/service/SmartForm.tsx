import { Checkbox, Group, MultiSelect, NumberInput, Select, Stack, Switch, Text, Textarea, TextInput } from '@mantine/core';
import { evaluateForm, isEmptyValue } from '@shared/form-runtime/form-runtime';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldSpec, FormSchema } from '../../api/types';
import { localized } from '../../app/format';
import { UserPicker } from './UserPicker';

export type FormValues = Record<string, unknown>;

/**
 * The smart form: draws a form definition and shows, hides and requires fields
 * live with the shared form runtime (the same code the API validates with), so
 * what the user sees is what the server will accept. Server errors arrive per
 * field through `errors`.
 */
export function SmartForm({
  form,
  values,
  onChange,
  errors,
  disabled,
}: {
  form: FormSchema;
  values: FormValues;
  onChange: (next: FormValues) => void;
  errors: Record<string, string>;
  disabled?: boolean;
}) {
  const { i18n } = useTranslation();
  const lng = i18n.language;
  const state = useMemo(() => evaluateForm(form.fields, values), [form, values]);

  return (
    <Stack gap="lg">
      {form.fields.map((f, i) => {
        const st = state.fields[i]!;
        if (!st.visible) return null;
        return (
          <FieldControl
            key={f.key}
            field={f}
            label={localized(f.label, lng)}
            description={f.help ? localized(f.help, lng) : undefined}
            required={st.required}
            value={f.readOnly ? st.value : values[f.key]}
            error={errors[f.key]}
            disabled={disabled}
            onChange={(v) => onChange({ ...values, [f.key]: v })}
          />
        );
      })}
    </Stack>
  );
}

/** Values to send: only fields visible now, without empty ones and without read-only fields (the server sets those). */
export function submittableValues(form: FormSchema, values: FormValues): FormValues {
  const st = evaluateForm(form.fields, values);
  const out: FormValues = {};
  form.fields.forEach((f, i) => {
    const v = values[f.key];
    if (st.fields[i]!.visible && !f.readOnly && !isEmptyValue(v)) out[f.key] = typeof v === 'string' ? v.trim() : v;
  });
  return out;
}

/** Client-side required check (the server checks again); returns errors by field key. */
export function missingRequired(form: FormSchema, values: FormValues, message: (label: string) => string, lng: string): Record<string, string> {
  const st = evaluateForm(form.fields, values);
  const errors: Record<string, string> = {};
  form.fields.forEach((f, i) => {
    const s = st.fields[i]!;
    if (s.visible && s.required && isEmptyValue(f.readOnly ? s.value : values[f.key])) errors[f.key] = message(localized(f.label, lng));
  });
  return errors;
}

interface ControlProps {
  field: FieldSpec;
  label: string;
  description?: string;
  required: boolean;
  value: unknown;
  error?: string;
  disabled?: boolean;
  onChange: (v: unknown) => void;
}

function FieldControl({ field, label, description, required, value, error, disabled, onChange }: ControlProps) {
  const { t, i18n } = useTranslation();
  const common = {
    label,
    description,
    required,
    error,
    disabled: disabled || field.readOnly,
    name: field.key,
    id: `field-${field.key}`,
  };
  const cfg = field.config as {
    maxLength?: number;
    minLength?: number;
    min?: number | string;
    max?: number | string;
    integer?: boolean;
    options?: { value: string; label: { en: string; ar?: string } }[];
    maxItems?: number;
  };
  const options = (cfg.options ?? []).map((o) => ({
    value: o.value,
    label: localized(o.label, i18n.language),
  }));

  switch (field.type) {
    case 'textarea':
      return <Textarea {...common} value={str(value)} maxLength={cfg.maxLength ?? 4000} onChange={(e) => onChange(e.currentTarget.value)} />;
    case 'email':
      return (
        <TextInput
          {...common}
          type="email"
          dir="ltr"
          autoComplete="email"
          value={str(value)}
          maxLength={320}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      );
    case 'number':
      return (
        <NumberInput
          {...common}
          value={typeof value === 'number' ? value : ''}
          min={typeof cfg.min === 'number' ? cfg.min : undefined}
          max={typeof cfg.max === 'number' ? cfg.max : undefined}
          allowDecimal={!cfg.integer}
          thousandSeparator=","
          onChange={(v) => onChange(typeof v === 'number' ? v : undefined)}
        />
      );
    case 'date':
      // Native date input: the phone's own picker, no date library in the bundle.
      return (
        <TextInput
          {...common}
          type="date"
          value={str(value)}
          min={typeof cfg.min === 'string' ? cfg.min : undefined}
          max={typeof cfg.max === 'string' ? cfg.max : undefined}
          onChange={(e) => onChange(e.currentTarget.value || undefined)}
        />
      );
    case 'boolean':
      return required ? (
        <Checkbox {...common} checked={value === true} onChange={(e) => onChange(e.currentTarget.checked ? true : undefined)} />
      ) : (
        <Switch {...common} checked={value === true} onChange={(e) => onChange(e.currentTarget.checked)} />
      );
    case 'select':
      return (
        <Select
          {...common}
          data={options}
          value={str(value) || null}
          placeholder={t('form.selectPlaceholder')}
          searchable={options.length > 8}
          clearable={!required}
          onChange={(v) => onChange(v ?? undefined)}
        />
      );
    case 'multiselect':
      return (
        <MultiSelect
          {...common}
          data={options}
          value={Array.isArray(value) ? (value as string[]) : []}
          maxValues={cfg.maxItems}
          placeholder={t('form.selectPlaceholder')}
          searchable={options.length > 8}
          onChange={(v) => onChange(v)}
        />
      );
    case 'user':
      return <UserPicker {...common} value={str(value) || null} onChange={(v) => onChange(v ?? undefined)} />;
    case 'text':
    default:
      return field.readOnly ? (
        <Group gap={4} align="baseline">
          <TextInput {...common} value={str(value)} readOnly />
          <Text size="xs" c="var(--app-text-muted)">
            {t('form.notEditable')}
          </Text>
        </Group>
      ) : (
        <TextInput {...common} value={str(value)} maxLength={cfg.maxLength ?? 1000} onChange={(e) => onChange(e.currentTarget.value)} />
      );
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
