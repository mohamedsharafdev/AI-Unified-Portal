import { arrayMove } from '@dnd-kit/sortable';
import {
  ActionIcon,
  Button,
  Card,
  Checkbox,
  Group,
  Menu,
  NativeSelect,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Tabs,
  TagsInput,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconBraces, IconPlus, IconScan, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldSpec, FormAccess, LocalizedText } from '../api/types';
import { localized } from '../app/format';
import { useSession } from '../app/session';
import { evaluateForm } from '@shared/form-runtime/form-runtime';
import { FieldControl, type FormValues, SmartForm } from '../features/service/SmartForm';
import type { DesignerCatalog, StageSpec } from './api';
import { ExpressionInput, LocalizedTextInput } from './components';
import { FieldPalette } from './FieldPalette';
import { InvoiceFill } from './InvoiceFill';
import { JsonEditor } from './JsonEditor';
import { FormCanvas, type FieldWidth } from './FormCanvas';
import { LivePreview } from './LivePreview';
import { PaperImport } from './paper/PaperImport';
import { EditorShell, type EditorContext, SaveBar, useGuidedEditor, useSaveDraft } from './EditorShell';
import {
  keyFromLabel,
  normalizeField,
  normalizeForm,
  type RawField,
  type RawForm,
  removeFromAccess,
  renameInAccess,
  setRoles,
  setStageMode,
  setSubmitHidden,
  type StageMode,
  stageMode,
} from './formModel';
import classes from './Studio.module.css';

/** Texts left empty in one language (Arabic label, help) are left out rather than sent empty. */
function withoutEmptyText<T>(v: T): T {
  if (Array.isArray(v)) return v.map(withoutEmptyText) as T;
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  const isText = 'en' in o && Object.keys(o).every((k) => k === 'en' || k === 'ar');
  if (isText) return (o.ar === '' || o.ar === undefined ? { en: o.en } : o) as T;
  return Object.fromEntries(
    Object.entries(o)
      .map(([k, x]) => [k, withoutEmptyText(x)])
      // An empty help text is no help text.
      .filter(([k, x]) => !(k === 'help' && (x as { en?: unknown } | undefined)?.en === '')),
  ) as T;
}

/** Full width is the default and is not written into the form. */
function withWidth(f: RawField, w: FieldWidth): RawField {
  const rest = { ...f };
  delete rest.width;
  return w === 'full' ? rest : { ...rest, width: w };
}

export function FormDesignerPage() {
  const { t } = useTranslation();
  return (
    <EditorShell kind="form" title={(item) => <bdi>{item.content.name || t('studio.kind.form')}</bdi>}>
      {(ctx) => <FormDesigner key={ctx.item.versionId} ctx={ctx} />}
    </EditorShell>
  );
}

function useDesignerCatalog() {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'designer-catalog'], queryFn: () => api.get<DesignerCatalog>('/studio/designer-catalog'), staleTime: Infinity });
}

/** Stage keys this form can set access for: from the flows in the same change and any already used. */
function stageKeysOf(ctx: EditorContext, access: FormAccess | undefined, lng: string): { key: string; name: string }[] {
  const out = new Map<string, string>();
  for (const it of ctx.change.items)
    if (it.kind === 'approval') for (const s of (it.content.spec?.stages ?? []) as StageSpec[]) out.set(s.key, (lng === 'ar' && s.nameAr) || s.name);
  for (const k of Object.keys(access?.stages ?? {})) if (!out.has(k)) out.set(k, k);
  return [...out].map(([key, name]) => ({ key, name }));
}

/**
 * Form Designer: the fields in order (drag, or move with the arrow buttons),
 * the selected field's properties, who sees and edits each field at each
 * approval stage, and a live preview as the requester or as an approver.
 */
export function FormDesigner({ ctx }: { ctx: EditorContext }) {
  const { t, i18n } = useTranslation();
  const initial = ctx.item.content.schema as unknown as RawForm;
  const [name, setName] = useState(ctx.item.content.name);
  const [form, setForm] = useState<RawForm>(() => structuredClone(initial ?? { fields: [] }));
  const [selected, setSelected] = useState<string | null>(form.fields[0]?.key ?? null);
  // The field whose settings float beside it on the canvas; follows the field when its key is renamed.
  const [panel, setPanel] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [extraStages, setExtraStages] = useState<string[]>([]);
  const saver = useSaveDraft(ctx);
  const ro = !ctx.editable;
  const [paperOpen, setPaperOpen] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  // Design only, design beside a live preview, or the preview alone (as the requester fills it).
  const [view, setView] = useState<'design' | 'split' | 'preview'>('split');
  const fieldTypes = useDesignerCatalog().data?.fieldTypes ?? [];
  // The service's numbering prefix (when the service is in the same change), shown on the preview.
  const prefix = ctx.change.items.find((it) => it.kind === 'service')?.content.numberPrefix as string | undefined;
  const shownCount = form.fields.filter((f) => !form.access?.submit?.hidden?.includes(f.key) && !f.prefill).length;

  const update = (next: RawForm) => {
    setForm(next);
    setDirty(true);
  };
  const keys = form.fields.map((f) => f.key);
  const idx = form.fields.findIndex((f) => f.key === selected);
  const field = idx >= 0 ? form.fields[idx]! : null;
  const stages = [
    ...stageKeysOf(ctx, form.access, i18n.language),
    ...extraStages.filter((k) => !stageKeysOf(ctx, form.access, i18n.language).some((s) => s.key === k)).map((key) => ({ key, name: key })),
  ];

  const setField = (patch: Partial<RawField>) => {
    if (idx < 0) return;
    const before = form.fields[idx]!;
    const after = Object.fromEntries(Object.entries({ ...before, ...patch }).filter(([, v]) => v !== undefined && v !== '')) as RawField;
    const fields = form.fields.map((f, i) => (i === idx ? after : f));
    const access = patch.key && patch.key !== before.key ? renameInAccess(form.access, before.key, patch.key) : form.access;
    update({ ...form, fields, access });
    if (patch.key) {
      setSelected(patch.key);
      if (panel === before.key) setPanel(patch.key);
    }
  };
  const addField = (type: string) => {
    const label = t(`studio.fieldType.${type}`);
    const key = keyFromLabel(label, keys);
    // Both languages filled from the start: an empty Arabic label would stop the form from being sent.
    const f: RawField = { key, type, label: { en: label, ar: i18n.getFixedT('ar')(`studio.fieldType.${type}`) } };
    if (type === 'select' || type === 'multiselect') f.options = [{ value: 'option_1', label: { en: 'Option 1', ar: 'الخيار 1' } }];
    const at = idx >= 0 ? idx + 1 : form.fields.length;
    update({ ...form, fields: [...form.fields.slice(0, at), f, ...form.fields.slice(at)] });
    setSelected(key);
    // A new field opens with its settings, ready to name.
    if (view !== 'preview') setPanel(key);
  };
  const removeField = (key: string) => {
    update({ fields: form.fields.filter((f) => f.key !== key), access: removeFromAccess(form.access, key) });
    setSelected(null);
  };
  /** A copy right after the field, under a new key ("Amount" gives amountCopy). */
  const cloneField = (key: string) => {
    const i = form.fields.findIndex((f) => f.key === key);
    if (i < 0) return;
    const src = form.fields[i]!;
    const copy: RawField = {
      ...structuredClone(src),
      key: keyFromLabel(`${src.key} copy`, keys),
      label: { en: `${src.label.en} (copy)`, ar: src.label.ar ? `${src.label.ar} (نسخة)` : '' },
    };
    update({ ...form, fields: [...form.fields.slice(0, i + 1), copy, ...form.fields.slice(i + 1)] });
    setSelected(copy.key);
  };
  /** A field's JSON applied: same checks as the key box (rule, not taken); access follows a new key. */
  const replaceField = (key: string, next: RawField): string | null => {
    if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(next.key)) return t('studio.form.keyRule');
    if (next.key !== key && keys.includes(next.key)) return t('studio.form.keyTaken');
    const access = next.key !== key ? renameInAccess(form.access, key, next.key) : form.access;
    update({ ...form, fields: form.fields.map((f) => (f.key === key ? next : f)), access });
    setSelected(next.key);
    return null;
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= form.fields.length) return;
    update({ ...form, fields: arrayMove(form.fields, from, to) });
  };

  const save = () =>
    saver.save({ name, schema: withoutEmptyText(form) }).then((ok) => {
      if (ok) setDirty(false);
      return ok;
    });
  useGuidedEditor(dirty, save);

  return (
    <>
      <SaveBar dirty={dirty} busy={saver.busy} error={saver.error} issues={saver.issues} onDismiss={saver.clearError} onSave={() => void save()} />
      <Tabs defaultValue="fields" keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="fields">{t('studio.form.fieldsTab')}</Tabs.Tab>
          <Tabs.Tab value="access">{t('studio.form.accessTab')}</Tabs.Tab>
          <Tabs.Tab value="preview">{t('studio.form.previewStagesTab')}</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="fields">
          <Group justify="flex-end" gap="sm" mb="md">
            {!ro && (
              <Button variant="default" leftSection={<IconScan size={16} />} onClick={() => setPaperOpen(true)}>
                {t('studio.paper.open')}
              </Button>
            )}
            <Button variant="default" leftSection={<IconBraces size={16} />} onClick={() => setJsonOpen(true)}>
              {t('studio.json.open')}
            </Button>
          </Group>
          {/* Add a field | the form as it looks on a desktop, each field's tools on hover. */}
          <div className={classes.designerWide}>
            {!ro && (
              <div className={classes.palette}>
                <FieldPalette types={fieldTypes} onAdd={addField} />
              </div>
            )}
            <Stack gap="md" miw={0}>
              <Card className={classes.panel} component="section" aria-labelledby="fields-title">
                <Group align="flex-end" gap="lg" wrap="nowrap">
                  <TextInput
                    label={t('studio.form.name')}
                    value={name}
                    onChange={(e) => (setName(e.currentTarget.value), setDirty(true))}
                    readOnly={ro}
                    required
                    style={{ flex: 1 }}
                  />
                  <div className={classes.canvasCount}>
                    <Title order={2} size="h5" id="fields-title">
                      {t('studio.form.fields', { count: form.fields.length })}
                    </Title>
                    <Text size="xs" c="var(--app-text-muted)">
                      {t('studio.form.fieldsSummary', { shown: shownCount, hidden: form.fields.length - shownCount })}
                    </Text>
                  </div>
                  <SegmentedControl
                    value={view}
                    onChange={(v) => setView(v as typeof view)}
                    aria-label={t('studio.canvas.view')}
                    data={(['design', 'split', 'preview'] as const).map((v) => ({ value: v, label: t(`studio.canvas.views.${v}`) }))}
                  />
                  {!ro && (
                    <div className={classes.addMenu}>
                      <AddFieldMenu onAdd={addField} />
                    </div>
                  )}
                </Group>
              </Card>
              <div className={classes.canvasRow} data-view={view}>
                {view !== 'preview' && (
                  <FormCanvas
                    fields={form.fields}
                    access={form.access}
                    selected={selected}
                    onSelect={setSelected}
                    onMove={move}
                    onClone={cloneField}
                    onRemove={removeField}
                    onReplace={replaceField}
                    onWidth={(key, w) => update({ ...form, fields: form.fields.map((f) => (f.key === key ? withWidth(f, w) : f)) })}
                    panel={panel}
                    onPanel={setPanel}
                    readOnly={ro}
                    title={name}
                    prefix={prefix}
                    settings={
                      field && (
                        <FieldProperties
                          key={idx}
                          inPanel
                          field={field}
                          index={idx}
                          keys={keys}
                          fields={form.fields}
                          access={form.access}
                          readOnly={ro}
                          onChange={setField}
                          onRoles={(roles) => update({ ...form, access: setRoles(form.access, field.key, roles) })}
                          onRemove={() => removeField(field.key)}
                        />
                      )
                    }
                  />
                )}
                {view !== 'design' && (
                  <div className={classes.canvasPreview}>
                    <LivePreview key={view} form={form} name={name} prefix={prefix} selected={selected} device={view === 'preview' ? 'desktop' : 'phone'} />
                  </div>
                )}
              </div>
            </Stack>
          </div>
          <PaperImport
            opened={paperOpen}
            onClose={() => setPaperOpen(false)}
            keys={keys}
            onAdd={(added) => {
              const at = idx >= 0 ? idx + 1 : form.fields.length;
              update({ ...form, fields: [...form.fields.slice(0, at), ...added, ...form.fields.slice(at)] });
              if (added[0]) setSelected(added[0].key);
            }}
          />
          <JsonEditor
            opened={jsonOpen}
            onClose={() => setJsonOpen(false)}
            name={name}
            form={form}
            types={fieldTypes}
            readOnly={ro}
            onApply={(next) => {
              update(next);
              setSelected(next.fields[0]?.key ?? null);
            }}
          />
        </Tabs.Panel>

        <Tabs.Panel value="access">
          <AccessMatrix
            form={form}
            stages={stages}
            readOnly={ro}
            onChange={(access) => update({ ...form, access })}
            onAddStage={(k) => setExtraStages((s) => [...s, k])}
          />
        </Tabs.Panel>

        <Tabs.Panel value="preview">
          <FormPreview form={form} stages={stages} />
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

function AddFieldMenu({ onAdd }: { onAdd: (type: string) => void }) {
  const { t } = useTranslation();
  const catalog = useDesignerCatalog();
  return (
    <Menu position="bottom-end" shadow="md">
      <Menu.Target>
        <Button size="compact-sm" variant="light" leftSection={<IconPlus size={14} />}>
          {t('studio.form.addField')}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {(catalog.data?.fieldTypes ?? []).map((type) => (
          <Menu.Item key={type} onClick={() => onAdd(type)}>
            {t(`studio.fieldType.${type}`, type)}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

const num = (v: string | number) => (v === '' || v === undefined ? undefined : Number(v));

function FieldProperties({
  field,
  index,
  keys,
  fields,
  access,
  readOnly,
  onChange,
  onRoles,
  onRemove,
  inPanel,
}: {
  /** In the canvas's floating panel: its own header names the field, so no title row here. */
  inPanel?: boolean;
  field: RawField;
  index: number;
  keys: string[];
  fields: RawField[];
  access: FormAccess | undefined;
  readOnly: boolean;
  onChange: (p: Partial<RawField>) => void;
  onRoles: (roles: string[]) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const catalog = useDesignerCatalog();
  const [keyDraft, setKeyDraft] = useState(field.key);
  const keyError =
    keyDraft !== field.key && keys.includes(keyDraft)
      ? t('studio.form.keyTaken')
      : !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(keyDraft)
        ? t('studio.form.keyRule')
        : null;
  // Conditions may only use fields declared before this one (no cycles).
  const earlier = keys.slice(0, index);
  const type = field.type;
  return (
    <fieldset disabled={readOnly} className={classes.fieldset}>
      <Stack gap="md">
        {!inPanel && (
          <Group justify="space-between" align="center">
            <Title order={2} size="h4">
              {t('studio.form.properties')}
            </Title>
            {!readOnly && (
              <Button variant="subtle" color="red" size="compact-sm" leftSection={<IconTrash size={14} />} onClick={onRemove}>
                {t('studio.form.removeField')}
              </Button>
            )}
          </Group>
        )}
        <LocalizedTextInput label={t('studio.form.label')} value={field.label} onChange={(label) => onChange({ label })} required />
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <TextInput
            label={t('studio.form.key')}
            description={t('studio.form.keyHelp')}
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.currentTarget.value)}
            onBlur={() => !keyError && keyDraft !== field.key && onChange({ key: keyDraft })}
            error={keyError}
            dir="ltr"
            classNames={{ input: classes.mono }}
          />
          <Select
            label={t('studio.form.type')}
            data={(catalog.data?.fieldTypes ?? [type]).map((x) => ({ value: x, label: t(`studio.fieldType.${x}`, x) }))}
            value={type}
            onChange={(v) => v && onChange({ type: v })}
            allowDeselect={false}
          />
        </SimpleGrid>
        <LocalizedTextInput
          label={t('studio.form.help')}
          value={field.help}
          onChange={(help) => onChange({ help: help.en || help.ar ? help : undefined })}
          multiline
        />

        <Select
          label={t('studio.form.prefill')}
          description={t('studio.form.prefillHelp')}
          data={[
            { value: '', label: t('studio.form.noPrefill') },
            ...(catalog.data?.prefillSources ?? []).map((s) => {
              const own = catalog.data?.customPrefill?.find((c) => c.source === s);
              return { value: s, label: own ? (i18n.language === 'ar' && own.labelAr) || own.label : t(`studio.prefill.${s.split('.')[1]}`, s) };
            }),
          ]}
          value={field.prefill ?? ''}
          onChange={(v) => onChange({ prefill: v || undefined, readOnly: v ? true : field.readOnly, ...(v ? { fromInvoice: undefined } : {}) })}
          allowDeselect={false}
        />
        <InvoiceFill field={field} fields={fields} index={index} onChange={onChange} />
        <Group gap="lg">
          <Switch
            label={t('studio.form.required')}
            checked={!!field.required}
            onChange={(e) => onChange({ required: e.currentTarget.checked || undefined })}
            disabled={!!field.prefill}
          />
          <Switch
            label={t('studio.form.readOnly')}
            checked={!!field.readOnly}
            onChange={(e) => onChange({ readOnly: e.currentTarget.checked || undefined })}
            disabled={!!field.prefill}
          />
        </Group>
        <ExpressionInput
          label={t('studio.form.visibleWhen')}
          description={t('studio.form.visibleWhenHelp')}
          value={field.visibleWhen ?? ''}
          onChange={(v) => onChange({ visibleWhen: v || undefined })}
          fields={earlier}
        />
        <ExpressionInput
          label={t('studio.form.requiredWhen')}
          description={t('studio.form.requiredWhenHelp')}
          value={field.requiredWhen ?? ''}
          onChange={(v) => onChange({ requiredWhen: v || undefined })}
          fields={earlier}
        />

        <TypeSettings field={field} onChange={onChange} />

        <TagsInput
          label={t('studio.form.roles')}
          description={t('studio.form.rolesHelp')}
          value={access?.roles?.[field.key] ?? []}
          onChange={onRoles}
          placeholder="hr.compensation"
          dir="ltr"
          splitChars={[',', ' ']}
        />
      </Stack>
    </fieldset>
  );
}

/** Settings that belong to the field's type (lengths, ranges, choices, files). */
function TypeSettings({ field, onChange }: { field: RawField; onChange: (p: Partial<RawField>) => void }) {
  const { t } = useTranslation();
  const n = (k: string) => (typeof field[k] === 'number' ? (field[k] as number) : '');
  switch (field.type) {
    case 'text':
    case 'textarea':
      return (
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
          <NumberInput label={t('studio.form.minLength')} value={n('minLength')} onChange={(v) => onChange({ minLength: num(v) })} min={0} />
          <NumberInput label={t('studio.form.maxLength')} value={n('maxLength')} onChange={(v) => onChange({ maxLength: num(v) })} min={1} max={4000} />
          <TextInput
            label={t('studio.form.pattern')}
            description={t('studio.form.patternHelp')}
            value={(field.pattern as string) ?? ''}
            onChange={(e) => onChange({ pattern: e.currentTarget.value || undefined })}
            dir="ltr"
            classNames={{ input: classes.mono }}
          />
        </SimpleGrid>
      );
    case 'number':
      return (
        <Group gap="sm" align="flex-end">
          <NumberInput label={t('studio.form.min')} value={n('min')} onChange={(v) => onChange({ min: num(v) })} />
          <NumberInput label={t('studio.form.max')} value={n('max')} onChange={(v) => onChange({ max: num(v) })} />
          <Checkbox
            label={t('studio.form.integer')}
            checked={!!field.integer}
            onChange={(e) => onChange({ integer: e.currentTarget.checked || undefined })}
            mb={8}
          />
        </Group>
      );
    case 'date':
      return (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <TextInput
            type="date"
            label={t('studio.form.minDate')}
            value={(field.min as string) ?? ''}
            onChange={(e) => onChange({ min: e.currentTarget.value || undefined })}
          />
          <TextInput
            type="date"
            label={t('studio.form.maxDate')}
            value={(field.max as string) ?? ''}
            onChange={(e) => onChange({ max: e.currentTarget.value || undefined })}
          />
        </SimpleGrid>
      );
    case 'select':
    case 'multiselect':
      return (
        <Stack gap="sm">
          <OptionsEditor value={(field.options as { value: string; label: LocalizedText }[]) ?? []} onChange={(options) => onChange({ options })} />
          {field.type === 'multiselect' && (
            <NumberInput label={t('studio.form.maxItems')} value={n('maxItems')} onChange={(v) => onChange({ maxItems: num(v) })} min={1} w={180} />
          )}
        </Stack>
      );
    case 'attachment':
      return <NumberInput label={t('studio.form.maxFiles')} value={n('maxFiles')} onChange={(v) => onChange({ maxFiles: num(v) })} min={1} max={20} w={180} />;
    default:
      return null;
  }
}

function OptionsEditor({
  value,
  onChange,
}: {
  value: { value: string; label: LocalizedText }[];
  onChange: (v: { value: string; label: LocalizedText }[]) => void;
}) {
  const { t } = useTranslation();
  const set = (i: number, p: Partial<{ value: string; label: LocalizedText }>) => onChange(value.map((o, j) => (j === i ? { ...o, ...p } : o)));
  return (
    <Stack gap="xs" component="fieldset" className={classes.fieldset}>
      <Text component="legend" fw={500} size="sm">
        {t('studio.form.options')}
      </Text>
      {value.map((o, i) => (
        <div key={i} className={classes.ruleRow}>
          <Group gap="xs" align="flex-end" wrap="wrap">
            <TextInput
              label={t('studio.form.optionValue')}
              value={o.value}
              onChange={(e) => set(i, { value: e.currentTarget.value })}
              dir="ltr"
              classNames={{ input: classes.mono }}
              w={140}
            />
            <TextInput
              label={t('studio.common.english')}
              value={o.label.en}
              onChange={(e) => set(i, { label: { ...o.label, en: e.currentTarget.value } })}
              dir="ltr"
              lang="en"
              style={{ flex: '1 1 9rem' }}
            />
            <TextInput
              label={t('studio.common.arabic')}
              value={o.label.ar ?? ''}
              onChange={(e) => set(i, { label: { ...o.label, ar: e.currentTarget.value } })}
              dir="rtl"
              lang="ar"
              style={{ flex: '1 1 9rem' }}
            />
            <ActionIcon
              variant="subtle"
              size="lg"
              color="red"
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              disabled={value.length === 1}
              aria-label={t('studio.common.remove')}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Group>
        </div>
      ))}
      <Button
        variant="subtle"
        size="compact-sm"
        leftSection={<IconPlus size={14} />}
        className={classes.inlineAdd}
        onClick={() =>
          onChange([...value, { value: `option_${value.length + 1}`, label: { en: `Option ${value.length + 1}`, ar: `الخيار ${value.length + 1}` } }])
        }
      >
        {t('studio.form.addOption')}
      </Button>
    </Stack>
  );
}

const MODES: StageMode[] = ['hidden', 'read', 'edit', 'required'];

/** Who sees and fills each field: on the request form, and at each approval stage. */
function AccessMatrix({
  form,
  stages,
  readOnly,
  onChange,
  onAddStage,
}: {
  form: RawForm;
  stages: { key: string; name: string }[];
  readOnly: boolean;
  onChange: (a: FormAccess | undefined) => void;
  onAddStage: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [newStage, setNewStage] = useState('');
  return (
    <Card className={classes.panel}>
      <Stack gap="md">
        <Text size="sm" c="var(--app-text-muted)">
          {t('studio.form.accessHelp')}
        </Text>
        <div className={classes.matrix}>
          <Table striped withTableBorder verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('studio.form.field')}</Table.Th>
                <Table.Th>{t('studio.form.onRequest')}</Table.Th>
                {stages.map((s) => (
                  <Table.Th key={s.key}>
                    <Text size="sm" fw={600}>
                      {s.name}
                    </Text>
                    <Text size="xs" ff="monospace" c="var(--app-text-muted)">
                      {s.key}
                    </Text>
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {form.fields.map((f) => {
                const label = localized(f.label, i18n.language) || f.key;
                return (
                  <Table.Tr key={f.key}>
                    <Table.Td>
                      <Text size="sm">{label}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Checkbox
                        label={t('studio.form.shownToRequester')}
                        checked={!form.access?.submit?.hidden?.includes(f.key)}
                        onChange={(e) => onChange(setSubmitHidden(form.access, f.key, !e.currentTarget.checked))}
                        disabled={readOnly}
                        styles={{ body: { justifyContent: 'center' } }}
                      />
                    </Table.Td>
                    {stages.map((s) => (
                      <Table.Td key={s.key}>
                        <NativeSelect
                          aria-label={`${label}, ${s.name}`}
                          data={MODES.map((m) => ({ value: m, label: t(`studio.form.mode.${m}`) }))}
                          value={stageMode(form.access, s.key, f.key)}
                          onChange={(e) => onChange(setStageMode(form.access, s.key, f.key, e.currentTarget.value as StageMode))}
                          disabled={readOnly}
                          size="xs"
                        />
                      </Table.Td>
                    ))}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </div>
        {stages.length === 0 && <Text size="sm">{t('studio.form.noStages')}</Text>}
        {!readOnly && (
          <Group gap="xs" align="flex-end">
            <TextInput
              label={t('studio.form.addStageKey')}
              description={t('studio.form.addStageKeyHelp')}
              value={newStage}
              onChange={(e) => setNewStage(e.currentTarget.value)}
              dir="ltr"
              classNames={{ input: classes.mono }}
              placeholder="manager"
            />
            <Button
              variant="default"
              disabled={!/^[a-z][a-z0-9_]{0,62}$/.test(newStage) || stages.some((s) => s.key === newStage)}
              onClick={() => {
                onAddStage(newStage);
                setNewStage('');
              }}
            >
              {t('studio.common.add')}
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}

/** The form as the requester sees it, or as an approver sees it at one stage. */
function FormPreview({ form, stages }: { form: RawForm; stages: { key: string; name: string }[] }) {
  const { t, i18n } = useTranslation();
  const [as, setAs] = useState('submit');
  const [values, setValues] = useState<FormValues>({});
  const schema = useMemo(() => normalizeForm(form), [form]);
  const view = as === 'submit' ? null : as;
  const stageState = useMemo(() => {
    if (!view) return null;
    const s = form.access?.stages?.[view] ?? {};
    return evaluateForm(schema.fields, values, { hidden: new Set(s.hidden ?? []), required: new Set(s.required ?? []) });
  }, [view, form, schema, values]);
  return (
    <Card className={classes.panel}>
      <Stack gap="md">
        <Select
          label={t('studio.form.previewAs')}
          value={as}
          onChange={(v) => v && setAs(v)}
          allowDeselect={false}
          data={[
            { value: 'submit', label: t('studio.form.asRequester') },
            ...stages.map((s) => ({ value: s.key, label: t('studio.form.asStage', { name: s.name }) })),
          ]}
          maw={360}
        />
        <Text size="sm" c="var(--app-text-muted)">
          {view ? t('studio.form.previewStageHelp') : t('studio.form.previewHelp')}
        </Text>
        {!view && <SmartForm form={schema} values={values} onChange={setValues} errors={{}} />}
        {view && stageState && (
          <Stack gap="lg">
            {schema.fields.map((f: FieldSpec, i) => {
              const st = stageState.fields[i]!;
              if (!st.visible) return null;
              const s = form.access?.stages?.[view] ?? {};
              const editable = !!(s.editable?.includes(f.key) || s.required?.includes(f.key));
              return (
                <FieldControl
                  key={f.key}
                  field={editable ? f : normalizeField({ ...(form.fields[i] as RawField), readOnly: true })}
                  label={localized(f.label, i18n.language)}
                  required={st.required}
                  value={values[f.key]}
                  disabled={!editable}
                  onChange={(v) => setValues({ ...values, [f.key]: v })}
                />
              );
            })}
          </Stack>
        )}
        <Group>
          <Button variant="subtle" onClick={() => setValues({})}>
            {t('studio.form.clearPreview')}
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
