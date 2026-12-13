import { ActionIcon, Button, Card, Group, Select, SimpleGrid, Stack, Switch, TagsInput, Text, Textarea, TextInput, Title } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../app/session';
import type { Audience, ChangeItem, FormVersion, ServiceContent, WorkflowVersion } from './api';
import { GroupPicker } from './components';
import { EditorShell, type EditorContext, SaveBar, useGuidedEditor, useSaveDraft } from './EditorShell';
import { normalizeForm, type RawForm } from './formModel';
import { typeSettingsEditor } from './registry';
import classes from './Studio.module.css';

export function ServiceEditorPage() {
  const { t, i18n } = useTranslation();
  return (
    <EditorShell kind="service" title={(item) => <bdi>{(i18n.language === 'ar' && item.content.nameAr) || item.content.name || t('studio.kind.service')}</bdi>}>
      {(ctx) => <ServiceEditor key={ctx.item.versionId} ctx={ctx} />}
    </EditorShell>
  );
}

/** The body the API takes to save a service draft, from its content and who may request it. */
export function serviceBody(v: ServiceContent, payload: ChangeItem['payload']) {
  return {
    name: v.name,
    ...(v.nameAr ? { nameAr: v.nameAr } : {}),
    description: v.description,
    ...(v.descriptionAr ? { descriptionAr: v.descriptionAr } : {}),
    category: v.category,
    ...(v.categoryAr ? { categoryAr: v.categoryAr } : {}),
    keywords: v.keywords ?? { en: [], ar: [] },
    formVersionId: v.formVersionId,
    ...(v.approvalDefinitionVersionId ? { approvalDefinitionVersionId: v.approvalDefinitionVersionId } : {}),
    defaultPriority: v.defaultPriority,
    ...(v.numberPrefix ? { numberPrefix: v.numberPrefix } : {}),
    typeSettings: v.typeSettings ?? {},
    payload: { audience: payload.audience ?? [{ kind: 'everyone' }], active: payload.active ?? true },
  };
}

/** Choices for the service's form or flow: drafts in this change first, then what the app has published. */
export function useChoices(ctx: EditorContext) {
  const { t } = useTranslation();
  const { api } = useSession();
  const draftLabel = t('studio.version.draft');
  const app = ctx.change.appCode;
  const forms = useQuery({ queryKey: ['studio', 'forms', app], queryFn: () => api.get<FormVersion[]>(`/studio/apps/${app}/forms`) });
  const flows = useQuery({ queryKey: ['studio', 'workflows', app], queryFn: () => api.get<WorkflowVersion[]>(`/studio/apps/${app}/workflows`) });
  const inChange = (kind: 'form' | 'approval') =>
    ctx.change.items
      .filter((i) => i.kind === kind)
      .map((i) => ({ value: i.versionId, label: `${i.content.name} · ${i.code} v${i.versionNo} · ${draftLabel}` }));
  const published = <T extends { id: string; name: string; code: string; versionNo: number; status: string }>(list: T[] | undefined, taken: string[]) =>
    (list ?? []).filter((v) => v.status === 'published' && !taken.includes(v.id)).map((v) => ({ value: v.id, label: `${v.name} · ${v.code} v${v.versionNo}` }));
  const formDrafts = inChange('form');
  const flowDrafts = inChange('approval');
  return {
    ready: forms.isSuccess && flows.isSuccess,
    forms: [
      ...formDrafts,
      ...published(
        forms.data,
        formDrafts.map((d) => d.value),
      ),
    ],
    flows: [
      ...flowDrafts,
      ...published(
        flows.data,
        flowDrafts.map((d) => d.value),
      ),
    ],
    formSchema: (id: string) =>
      (ctx.change.items.find((i) => i.versionId === id)?.content.schema as RawForm | undefined) ??
      (forms.data?.find((f) => f.id === id)?.schema as RawForm | undefined),
  };
}

/**
 * Service editor: names and description in both languages, category, which form
 * and approval flow it uses, who can request it, and the settings its module
 * adds (e.g. Case Workflow follow-up tasks), each module through its own editor.
 */
export type ServiceSection = 'basics' | 'parts' | 'audience' | 'ext';
const ALL_SECTIONS: ServiceSection[] = ['basics', 'parts', 'audience', 'ext'];

/** The parts of a service the module adds (e.g. Case Workflow follow-up tasks), if any. */
export const serviceExtension = (sysClassName: string | undefined) => (sysClassName ? typeSettingsEditor(sysClassName) : undefined);

export function ServiceEditor({
  ctx,
  sections = ALL_SECTIONS,
  titled = true,
}: {
  ctx: EditorContext;
  sections?: ServiceSection[];
  /** Off on the guided page, whose step already names the section. */
  titled?: boolean;
}) {
  const { t } = useTranslation();
  const c = ctx.item.content as ServiceContent;
  const [v, setV] = useState<ServiceContent>(() => structuredClone(c));
  const [audience, setAudience] = useState<Audience[]>(() => ctx.item.payload.audience ?? [{ kind: 'everyone' }]);
  const [active, setActive] = useState(ctx.item.payload.active ?? true);
  const [dirty, setDirty] = useState(false);
  const saver = useSaveDraft(ctx);
  const choices = useChoices(ctx);
  const ro = !ctx.editable;
  const set = (p: Partial<ServiceContent>) => {
    setV({ ...v, ...p });
    setDirty(true);
  };
  const ext = typeSettingsEditor(v.sysClassName);
  const schema = choices.formSchema(v.formVersionId);
  const fields = schema ? normalizeForm(schema).fields : [];
  const save = () =>
    saver.save(serviceBody(v, { audience, active })).then((ok) => {
      if (ok) setDirty(false);
      return ok;
    });
  useGuidedEditor(dirty, save);
  const show = (x: ServiceSection) => sections.includes(x);

  return (
    <>
      <SaveBar dirty={dirty} busy={saver.busy} error={saver.error} issues={saver.issues} onDismiss={saver.clearError} onSave={() => void save()} />
      <fieldset disabled={ro} className={classes.fieldset}>
        <Stack gap="lg">
          {show('basics') && (
            <Card className={classes.panel} component="section" aria-label={t('studio.service.basics')}>
              <Stack gap="sm">
                {titled && (
                  <Title order={2} size="h4">
                    {t('studio.service.basics')}
                  </Title>
                )}
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  <TextInput
                    label={`${t('studio.service.name')} (${t('studio.common.english')})`}
                    value={v.name}
                    onChange={(e) => set({ name: e.currentTarget.value })}
                    dir="ltr"
                    lang="en"
                    required
                  />
                  <TextInput
                    label={`${t('studio.service.name')} (${t('studio.common.arabic')})`}
                    value={v.nameAr ?? ''}
                    onChange={(e) => set({ nameAr: e.currentTarget.value || null })}
                    dir="rtl"
                    lang="ar"
                  />
                </SimpleGrid>
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  <Textarea
                    label={`${t('studio.service.description')} (${t('studio.common.english')})`}
                    value={v.description}
                    onChange={(e) => set({ description: e.currentTarget.value })}
                    autosize
                    minRows={2}
                    maxLength={4000}
                    dir="ltr"
                    lang="en"
                  />
                  <Textarea
                    label={`${t('studio.service.description')} (${t('studio.common.arabic')})`}
                    value={v.descriptionAr ?? ''}
                    onChange={(e) => set({ descriptionAr: e.currentTarget.value || null })}
                    autosize
                    minRows={2}
                    maxLength={4000}
                    dir="rtl"
                    lang="ar"
                  />
                  <TextInput
                    label={`${t('studio.service.category')} (${t('studio.common.english')})`}
                    value={v.category}
                    onChange={(e) => set({ category: e.currentTarget.value })}
                    dir="ltr"
                    lang="en"
                    required
                  />
                  <TextInput
                    label={`${t('studio.service.category')} (${t('studio.common.arabic')})`}
                    value={v.categoryAr ?? ''}
                    onChange={(e) => set({ categoryAr: e.currentTarget.value || null })}
                    dir="rtl"
                    lang="ar"
                  />
                  <TagsInput
                    label={`${t('studio.service.keywords')} (${t('studio.common.english')})`}
                    description={t('studio.service.keywordsHelp')}
                    value={v.keywords?.en ?? []}
                    onChange={(en) => set({ keywords: { en, ar: v.keywords?.ar ?? [] } })}
                    maxTags={30}
                    splitChars={[',']}
                    dir="ltr"
                    lang="en"
                  />
                  <TagsInput
                    label={`${t('studio.service.keywords')} (${t('studio.common.arabic')})`}
                    description={t('studio.service.keywordsHelpAr')}
                    value={v.keywords?.ar ?? []}
                    onChange={(ar) => set({ keywords: { en: v.keywords?.en ?? [], ar } })}
                    maxTags={30}
                    splitChars={[',', '،']}
                    dir="rtl"
                    lang="ar"
                  />
                </SimpleGrid>
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  <Select
                    label={t('studio.service.priority')}
                    data={[1, 2, 3, 4, 5].map((p) => ({ value: String(p), label: t(`studio.priority.${p}`) }))}
                    value={String(v.defaultPriority)}
                    onChange={(p) => p && set({ defaultPriority: Number(p) })}
                    allowDeselect={false}
                  />
                  <TextInput
                    label={t('studio.service.numberPrefix')}
                    description={
                      v.numberPrefix && validPrefix(v.numberPrefix)
                        ? t('studio.service.numberPrefixExample', { example: exampleNumber(v.numberPrefix) })
                        : t('studio.service.numberPrefixHelp')
                    }
                    placeholder="HR-LV"
                    value={v.numberPrefix ?? ''}
                    onChange={(e) => set({ numberPrefix: maskPrefix(e.currentTarget.value) || null })}
                    error={v.numberPrefix && !validPrefix(v.numberPrefix) ? t('studio.service.numberPrefixShort') : undefined}
                    maxLength={5}
                    dir="ltr"
                    ff="monospace"
                    autoComplete="off"
                  />
                </SimpleGrid>
              </Stack>
            </Card>
          )}

          {show('parts') && (
            <Card className={classes.panel} component="section" aria-label={t('studio.service.parts')}>
              <Stack gap="sm">
                {titled && (
                  <Title order={2} size="h4">
                    {t('studio.service.parts')}
                  </Title>
                )}
                <Select
                  label={t('studio.service.form')}
                  data={choices.forms}
                  value={v.formVersionId}
                  onChange={(id) => id && set({ formVersionId: id })}
                  error={choices.ready && !choices.forms.some((o) => o.value === v.formVersionId) ? t('studio.service.pickForm') : undefined}
                  allowDeselect={false}
                  searchable
                  required
                />
                <Select
                  label={t('studio.service.workflow')}
                  description={t('studio.service.workflowHelp')}
                  data={choices.flows}
                  value={v.approvalDefinitionVersionId}
                  onChange={(id) => set({ approvalDefinitionVersionId: id })}
                  error={
                    v.approvalDefinitionVersionId && !choices.flows.some((o) => o.value === v.approvalDefinitionVersionId)
                      ? t('studio.service.pickFlow')
                      : undefined
                  }
                  searchable
                  clearable
                />
              </Stack>
            </Card>
          )}

          {show('audience') && (
            <Card className={classes.panel} component="section" aria-label={t('studio.service.audience')}>
              <Stack gap="sm">
                {titled && (
                  <Title order={2} size="h4">
                    {t('studio.service.audience')}
                  </Title>
                )}
                <Text size="sm" c="var(--app-text-muted)">
                  {t('studio.service.audienceHelp')}
                </Text>
                <AudienceEditor value={audience} onChange={(a) => (setAudience(a), setDirty(true))} />
                <Switch
                  label={t('studio.service.activeLabel')}
                  description={t('studio.service.activeHelp')}
                  checked={active}
                  onChange={(e) => (setActive(e.currentTarget.checked), setDirty(true))}
                />
              </Stack>
            </Card>
          )}

          {show('ext') && ext && (
            <Card className={classes.panel} component="section" aria-label={t(ext.titleKey)}>
              <Stack gap="sm">
                {titled && (
                  <Title order={2} size="h4">
                    {t(ext.titleKey)}
                  </Title>
                )}
                <ext.Editor value={v.typeSettings ?? {}} onChange={(typeSettings) => set({ typeSettings })} fields={fields} />
              </Stack>
            </Card>
          )}
        </Stack>
      </fieldset>
    </>
  );
}

const KINDS = ['everyone', 'group', 'role', 'company'] as const;

function AudienceEditor({ value, onChange }: { value: Audience[]; onChange: (v: Audience[]) => void }) {
  const { t } = useTranslation();
  const { me } = useSession();
  const set = (i: number, a: Audience) => onChange(value.map((x, j) => (j === i ? a : x)));
  const blank = (k: Audience['kind']): Audience =>
    k === 'group' ? { kind: k, groupId: '' } : k === 'role' ? { kind: k, role: '' } : k === 'company' ? { kind: k, companyId: '' } : { kind: k };
  return (
    <Stack gap="xs">
      {value.length === 0 && <Text size="sm">{t('studio.audience.nobody')}</Text>}
      {value.map((a, i) => (
        <Group key={i} gap="xs" align="flex-end" wrap="wrap" className={classes.ruleRow}>
          <Select
            label={t('studio.audience.who')}
            data={KINDS.map((k) => ({ value: k, label: t(`studio.audience.${k}`) }))}
            value={a.kind}
            onChange={(k) => k && set(i, blank(k as Audience['kind']))}
            allowDeselect={false}
            className={classes.ruleType}
          />
          <div className={classes.ruleTarget}>
            {a.kind === 'group' && (
              <GroupPicker label={t('studio.flow.group')} value={a.groupId || null} onChange={(g) => set(i, { kind: 'group', groupId: g ?? '' })} required />
            )}
            {a.kind === 'role' && (
              <TextInput
                label={t('studio.flow.role')}
                value={a.role}
                onChange={(e) => set(i, { kind: 'role', role: e.currentTarget.value })}
                dir="ltr"
                required
              />
            )}
            {a.kind === 'company' && (
              <Select
                label={t('studio.audience.company')}
                data={me.companies.map((co) => ({ value: co.id, label: co.name }))}
                value={a.companyId || null}
                onChange={(co) => set(i, { kind: 'company', companyId: co ?? '' })}
                required
              />
            )}
          </div>
          <ActionIcon variant="subtle" color="red" size="lg" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label={t('studio.common.remove')}>
            <IconTrash size={18} />
          </ActionIcon>
        </Group>
      ))}
      <Button
        variant="subtle"
        size="compact-sm"
        leftSection={<IconPlus size={14} />}
        className={classes.inlineAdd}
        onClick={() => onChange([...value, { kind: 'group', groupId: '' }])}
      >
        {t('studio.audience.add')}
      </Button>
    </Stack>
  );
}

/** Reference prefix: department, a dash, then service (HR-LV, FIN-PROC), 2 to 5 capitals on each side. */
export function maskPrefix(raw: string): string {
  const [dept = '', ...rest] = raw
    .toUpperCase()
    .replace(/[^A-Z-]/g, '')
    .split('-');
  const svc = rest.join('');
  return raw.includes('-') ? `${dept.slice(0, 5)}-${svc.slice(0, 5)}` : dept.slice(0, 5);
}

/** Two parts of 2 to 5 letters (FIN-PROC); a plain prefix of 2 to 5 letters (LV, REQ) set before still counts. */
export function validPrefix(p: string): boolean {
  return /^[A-Z]{2,5}(-[A-Z]{2,5})?$/.test(p);
}

/** The first number a prefix gives: HR-LV-2026-00001 (counted per year), or LV0000001 for a plain prefix. */
export function exampleNumber(p: string): string {
  return p.includes('-') ? `${p}-${new Date().getFullYear()}-00001` : `${p}0000001`;
}
