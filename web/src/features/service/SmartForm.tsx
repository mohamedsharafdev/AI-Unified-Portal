import { Box, Button, Checkbox, Group, Loader, MultiSelect, NumberInput, Select, Switch, Text, Textarea, TextInput } from '@mantine/core';
import { evaluateForm, isEmptyValue } from '@shared/form-runtime/form-runtime';
import { IconAlertTriangle, IconCheck, IconLock, IconScan, IconSparkles } from '@tabler/icons-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldSpec, FormSchema, ScannedField } from '../../api/types';
import { localized } from '../../app/format';
import { AttachmentField } from './AttachmentField';
import { type FilledValue, type InvoiceTarget, LOW_CONFIDENCE, type Source } from './invoice/invoiceParse';
import classes from './SmartForm.module.css';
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
  files,
  scan,
}: {
  form: FormSchema;
  values: FormValues;
  onChange: (next: FormValues) => void;
  errors: Record<string, string>;
  disabled?: boolean;
  /** Where attachment fields upload to: the saved request, or how to save it first. */
  files?: FilesTarget;
  /** Values the AI read from a scanned document: marked, and the unsure ones held for a check. */
  scan?: ScanMarks;
}) {
  const { i18n } = useTranslation();
  const lng = i18n.language;
  // Fields only approvers fill (access.submit.hidden) are not on the requester's form.
  const state = useMemo(() => evaluateForm(form.fields, values, submitOverrides(form)), [form, values]);
  const invoice = useInvoiceFill(form, values, onChange);

  return (
    <div className={classes.gridBox}>
      <div className={classes.grid}>
        {form.fields.map((f, i) => {
          const st = state.fields[i]!;
          if (!st.visible) return null;
          const read = scan?.fields[f.key];
          const control = (
            <FieldControl
              field={f}
              label={localized(f.label, lng)}
              description={f.help ? localized(f.help, lng) : undefined}
              required={st.required}
              value={f.readOnly ? st.value : values[f.key]}
              error={errors[f.key]}
              disabled={disabled}
              files={files}
              onChange={(v) => {
                invoice.touched(f.key);
                if (read) scan!.onConfirm(f.key);
                onChange({ ...values, [f.key]: v });
              }}
              autofill={read ? undefined : invoice.filled[f.key]}
              onFile={invoice.reads(f.key) ? (file) => invoice.read(f.key, file) : undefined}
              note={invoice.note(f.key)}
            />
          );
          return (
            <div key={f.key} data-field={f.key} data-width={f.width} className={classes.cell}>
              {read ? (
                <ScanMark fieldKey={f.key} read={read} confirmed={scan!.confirmed.has(f.key)} onConfirm={() => scan!.onConfirm(f.key)}>
                  {control}
                </ScanMark>
              ) : (
                control
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface ScanMarks {
  fields: Record<string, ScannedField>;
  /** Unsure values the requester has checked (or changed). */
  confirmed: Set<string>;
  onConfirm: (key: string) => void;
}

/** Below this the AI's reading waits for the requester's check. */
export const SCAN_SURE = 0.9;

/** A field the AI filled: a "Read by AI" mark, and for an unsure value what was read and a check. */
function ScanMark({
  fieldKey,
  read,
  confirmed,
  onConfirm,
  children,
}: {
  fieldKey: string;
  read: ScannedField;
  confirmed: boolean;
  onConfirm: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const low = read.confidence < SCAN_SURE && !confirmed;
  const pct = Math.round(read.confidence * 100);
  return (
    <Box className={classes.scan} data-low={low || undefined} data-scan-low={low ? fieldKey : undefined}>
      <span className={classes.scanBadge} data-low={low || undefined} title={read.quote ? t('form.scan.readAs', { quote: read.quote }) : undefined}>
        {low ? <IconAlertTriangle size={12} aria-hidden /> : <IconSparkles size={12} aria-hidden />}
        {low ? t('form.scan.check', { pct }) : confirmed && read.confidence < SCAN_SURE ? t('form.scan.checked') : t('form.scan.read')}
      </span>
      {children}
      {low && (
        <Group gap="xs" mt={6} wrap="wrap" className={classes.scanNote}>
          <Text size="xs">{read.quote ? t('form.scan.readAsCheck', { quote: read.quote }) : t('form.scan.unsure')}</Text>
          <Button size="compact-xs" variant="light" color="yellow" leftSection={<IconCheck size={12} />} onClick={onConfirm}>
            {t('form.scan.looksRight')}
          </Button>
        </Group>
      )}
    </Box>
  );
}

type Reading = { state: 'busy' } | { state: 'done'; source: Source | null; count: number; low: number } | { state: 'failed' };

/**
 * Invoice auto-fill: when a file is attached to a field other fields read from
 * (fromInvoice), the invoice is read in the browser and those fields are filled, unless
 * the requester already typed something there. Values read with less certainty are
 * highlighted for checking. Nothing is sent anywhere; the requester can change every value.
 */
function useInvoiceFill(form: FormSchema, values: FormValues, onChange: (next: FormValues) => void) {
  const { t } = useTranslation();
  const [filled, setFilled] = useState<Record<string, FilledValue>>({});
  const [reading, setReading] = useState<Record<string, Reading>>({});
  const latest = useRef({ values, onChange, filled });
  useEffect(() => {
    latest.current = { values, onChange, filled };
  });
  const targets = (att: string): InvoiceTarget[] =>
    form.fields
      .filter((f) => f.fromInvoice?.attachment === att)
      .map((f) => ({ key: f.key, type: f.type, read: f.fromInvoice!.read, anchors: f.fromInvoice!.anchors }));

  const read = async (att: string, file: File) => {
    setReading((r) => ({ ...r, [att]: { state: 'busy' } }));
    try {
      const { readInvoice } = await import('./invoice/readInvoice');
      const res = await readInvoice(file, targets(att));
      const cur = latest.current;
      // Keep what the requester typed; replace only empty fields or ones filled from an earlier invoice.
      const take = Object.entries(res.values).filter(([k]) => isEmptyValue(cur.values[k]) || cur.filled[k]);
      if (take.length) cur.onChange({ ...cur.values, ...Object.fromEntries(take.map(([k, v]) => [k, v.value])) });
      setFilled((f) => ({ ...f, ...Object.fromEntries(take) }));
      setReading((r) => ({
        ...r,
        [att]: { state: 'done', source: res.source, count: take.length, low: take.filter(([, v]) => v.confidence < LOW_CONFIDENCE).length },
      }));
    } catch {
      setReading((r) => ({ ...r, [att]: { state: 'failed' } }));
    }
  };

  const note = (att: string): ReactNode => {
    const r = reading[att];
    if (!r) return null;
    if (r.state === 'busy')
      return (
        <Group gap={8} className={classes.note} role="status">
          <Loader size={14} />
          <Text size="sm">{t('form.invoice.reading')}</Text>
        </Group>
      );
    const none = r.state === 'failed' || r.count === 0;
    return (
      <Group gap={8} className={classes.note} data-tone={none ? 'none' : r.low ? 'low' : 'ok'} role="status" wrap="nowrap">
        {none ? <IconAlertTriangle size={16} aria-hidden /> : <IconScan size={16} aria-hidden />}
        <Text size="sm">
          {none
            ? t('form.invoice.nothing')
            : t(`form.invoice.filled.${r.source ?? 'text'}`, { count: r.count }) + (r.low ? ` ${t('form.invoice.check', { count: r.low })}` : '')}
        </Text>
      </Group>
    );
  };

  return {
    filled,
    read: (att: string, file: File) => void read(att, file),
    reads: (att: string) => form.fields.some((f) => f.fromInvoice?.attachment === att),
    touched: (key: string) => filled[key] && setFilled(({ [key]: _gone, ...rest }) => rest),
    note,
  };
}

export interface FilesTarget {
  /** The saved request the files belong to; null before the first save. */
  taskId: string | null;
  /**
   * A new request: saves it quietly as a draft the first time a file is added (files belong to a
   * saved request so they can be scanned) and returns its id. The page stays as it is.
   */
  ensureTask?: () => Promise<string>;
}

const submitOverrides = (form: FormSchema) => ({ hidden: new Set(form.access?.submit?.hidden ?? []) });

/** Values to send: only fields visible now, without empty ones and without read-only fields (the server sets those). */
export function submittableValues(form: FormSchema, values: FormValues): FormValues {
  const st = evaluateForm(form.fields, values, submitOverrides(form));
  const out: FormValues = {};
  form.fields.forEach((f, i) => {
    const v = values[f.key];
    if (st.fields[i]!.visible && !f.readOnly && !isEmptyValue(v)) out[f.key] = typeof v === 'string' ? v.trim() : v;
  });
  return out;
}

/** Client-side required check (the server checks again); returns errors by field key. */
export function missingRequired(form: FormSchema, values: FormValues, message: (label: string) => string, lng: string): Record<string, string> {
  const st = evaluateForm(form.fields, values, submitOverrides(form));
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
  files?: FilesTarget;
  onChange: (v: unknown) => void;
  /** Set when the value was read from an invoice (highlighted; gold when less certain). */
  autofill?: FilledValue;
  onFile?: (file: File) => void;
  note?: ReactNode;
}

/** One field's input, by type. Also used for the fields an approver fills at their stage. */
export function FieldControl(props: ControlProps) {
  const { t } = useTranslation();
  const a = props.autofill;
  if (!a) return <FieldInput {...props} />;
  const low = a.confidence < LOW_CONFIDENCE;
  return (
    <Box className={classes.filled} data-low={low || undefined}>
      <FieldInput {...props} description={[props.description, t(low ? 'form.invoice.fieldLow' : 'form.invoice.field')].filter(Boolean).join(' · ')} />
    </Box>
  );
}

function FieldInput({ field, label, description, required, value, error, disabled, files, onChange, onFile, note }: ControlProps) {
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
    case 'attachment':
      return (
        <AttachmentField
          {...common}
          maxFiles={typeof field.config.maxFiles === 'number' ? field.config.maxFiles : 10}
          value={Array.isArray(value) ? (value as string[]) : []}
          files={files ?? { taskId: null }}
          onChange={(v) => onChange(v.length ? v : undefined)}
          onFile={onFile}
          note={note}
        />
      );
    case 'text':
    default:
      return field.readOnly ? (
        <TextInput
          {...common}
          disabled={disabled}
          readOnly
          variant="filled"
          value={str(value)}
          description={description ?? (field.prefill ? t('form.fromProfile') : t('form.notEditable'))}
          rightSection={<IconLock size={16} aria-hidden />}
        />
      ) : (
        <TextInput {...common} value={str(value)} maxLength={cfg.maxLength ?? 1000} onChange={(e) => onChange(e.currentTarget.value)} />
      );
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
