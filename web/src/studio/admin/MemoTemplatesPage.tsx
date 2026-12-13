import { Badge, Button, Card, Code, FileButton, Group, Menu, Modal, MultiSelect, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconBookmark, IconDots, IconDownload, IconFilePlus, IconPencil, IconReplace, IconStar, IconTrash, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { useCtsUnits } from '../../features/cts/RecipientPicker';
import classes from '../Studio.module.css';
import { Muted, usePeopleAdmin } from './AdminShared';
import { type FieldMap, MemoTemplateMapping } from './MemoTemplateMapping';

export interface MemoTemplate {
  id: string;
  name: string;
  nameAr: string | null;
  fileName: string;
  isDefault: boolean;
  unitIds: string[];
  active: boolean;
  updatedAt: string;
  updatedBy: string;
  sizeBytes: number;
  /** Which memo field each of the Word file's bookmarks holds. */
  fieldMap: FieldMap;
}

const KEY = ['cts', 'memo-templates'];
const DOCX = '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Memo templates: the organisation's letterheads as Word files. Each has a name in both languages
 * and the departments that may use it; one is the default. Authors pick one when they start a memo.
 */
/** The marks a template can carry: the printed details, and where the memo is written. */
const MARKS = ['from', 'to', 'date', 'reference', 'subject', 'body'];

export function MemoTemplatesPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const { admin, loading } = usePeopleAdmin();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<MemoTemplate[]>('/cts/memo-templates'), enabled: admin });
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<MemoTemplate | null>(null);
  const [mapping, setMapping] = useState<MemoTemplate | null>(null);

  const act = async (k: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(k);
    try {
      const r = await fn();
      await qc.invalidateQueries({ queryKey: ['cts'] });
      notify(done, 'green');
      return r;
    } catch (e) {
      notify(errorMessage(e, t), 'red');
      return null;
    } finally {
      setBusy(null);
    }
  };
  const add = async (f: File) => {
    const name = f.name.replace(/\.docx$/i, '');
    const made = (await act(
      'add',
      () => api.post<MemoTemplate>(`/cts/memo-templates?fileName=${encodeURIComponent(f.name)}&name=${encodeURIComponent(name)}`, f),
      t('studio.memoTemplates.added'),
    )) as MemoTemplate | null;
    // Straight to the field mapping: the likely fields are already chosen, to be checked.
    if (made) setMapping(made);
  };

  return (
    <>
      <PageHeader
        back={{ to: '/studio', label: t('studio.title') }}
        title={t('studio.memoTemplates.title')}
        subtitle={t('studio.memoTemplates.subtitle')}
        actions={
          admin && (
            <FileButton accept={DOCX} onChange={(f) => f && void add(f)}>
              {(props) => (
                <Button {...props} leftSection={<IconUpload size={16} />} loading={busy === 'add'}>
                  {t('studio.memoTemplates.add')}
                </Button>
              )}
            </FileButton>
          )
        }
      />
      {!loading && !admin ? (
        <Card className={classes.panel}>
          <EmptyState title={t('studio.settings.adminOnly')} />
        </Card>
      ) : (
        <QueryState isLoading={q.isLoading || loading} error={q.error} retry={() => void q.refetch()}>
          {q.data && q.data.length === 0 && (
            <Card className={classes.panel}>
              <EmptyState title={t('studio.memoTemplates.empty')} />
            </Card>
          )}
          {admin && (
            <Card className={classes.panel} component="section" aria-labelledby="tpl-how" mb="md">
              <Text fw={600} id="tpl-how" mb={4}>
                {t('studio.memoTemplates.howTitle')}
              </Text>
              <Text size="sm" c="dimmed">
                {t('studio.memoTemplates.how')}
              </Text>
              <Group gap={6} my={8} dir="ltr">
                {MARKS.map((m) => (
                  <Code key={m}>{`{{${m}}}`}</Code>
                ))}
              </Group>
              <Text size="sm" c="dimmed">
                {t('studio.memoTemplates.howBody', { body: '{{body}}' })}
              </Text>
            </Card>
          )}
          <div className={classes.templateGrid}>
            {q.data?.map((tpl) => (
              <TemplateCard
                key={tpl.id}
                tpl={tpl}
                busy={busy}
                onEdit={() => setEditing(tpl)}
                onMap={() => setMapping(tpl)}
                onDefault={() =>
                  void act(`def-${tpl.id}`, () => api.put(`/cts/memo-templates/${tpl.id}`, { isDefault: true }), t('studio.memoTemplates.defaultSet'))
                }
                onReplace={(f) =>
                  void act(
                    `file-${tpl.id}`,
                    () => api.putFile(`/cts/memo-templates/${tpl.id}/file?fileName=${encodeURIComponent(f.name)}`, f),
                    t('studio.memoTemplates.replaced'),
                  )
                }
                onActive={(on) => void act(`on-${tpl.id}`, () => api.put(`/cts/memo-templates/${tpl.id}`, { active: on }), t('studio.memoTemplates.saved'))}
                onRemove={() => void act(`rm-${tpl.id}`, () => api.delete(`/cts/memo-templates/${tpl.id}`), t('studio.memoTemplates.removed'))}
              />
            ))}
          </div>
        </QueryState>
      )}
      {mapping && (
        <MemoTemplateMapping
          templateId={mapping.id}
          name={(i18n.language === 'ar' && mapping.nameAr) || mapping.name}
          onClose={() => setMapping(null)}
          onSave={(fieldMap) =>
            void act('map', () => api.put(`/cts/memo-templates/${mapping.id}`, { fieldMap }), t('studio.memoTemplates.mappingSaved')).then(
              (r) => r && setMapping(null),
            )
          }
          saving={busy === 'map'}
        />
      )}
      {editing && (
        <EditTemplate
          tpl={editing}
          onClose={() => setEditing(null)}
          onSave={(body) =>
            void act('edit', () => api.put(`/cts/memo-templates/${editing.id}`, body), t('studio.memoTemplates.saved')).then((r) => r && setEditing(null))
          }
          saving={busy === 'edit'}
        />
      )}
    </>
  );
}

function TemplateCard({
  tpl,
  busy,
  onEdit,
  onMap,
  onDefault,
  onReplace,
  onActive,
  onRemove,
}: {
  tpl: MemoTemplate;
  busy: string | null;
  onEdit: () => void;
  onMap: () => void;
  onDefault: () => void;
  onReplace: (f: File) => void;
  onActive: (on: boolean) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const units = useCtsUnits();
  const unitName = (id: string) => {
    const u = units.data?.find((x) => x.id === id);
    return (u && ((i18n.language === 'ar' && u.nameAr) || u.name)) || '';
  };
  const download = async () => {
    const f = await api.file(`/cts/memo-templates/${tpl.id}/file`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob);
    a.download = f.fileName;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const name = (i18n.language === 'ar' && tpl.nameAr) || tpl.name;
  return (
    <Card className={classes.panel} data-inactive={!tpl.active || undefined} data-template={tpl.name}>
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Group gap="sm" wrap="nowrap" miw={0}>
            <span className={classes.wordTile}>W</span>
            <Stack gap={0} miw={0}>
              <Group gap={6} wrap="nowrap">
                <Text fw={600} truncate="end">
                  <bdi>{name}</bdi>
                </Text>
                {tpl.isDefault && (
                  <Badge size="sm" variant="light" leftSection={<IconStar size={11} />}>
                    {t('studio.memoTemplates.default')}
                  </Badge>
                )}
              </Group>
              <Muted>
                <bdi>{tpl.fileName}</bdi> · {formatDateTime(tpl.updatedAt, i18n.language)}
              </Muted>
            </Stack>
          </Group>
          <Menu position="bottom-end" withinPortal shadow="md">
            <Menu.Target>
              <Button variant="subtle" color="gray" size="compact-sm" aria-label={t('studio.memoTemplates.more', { name })}>
                <IconDots size={16} />
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item leftSection={<IconBookmark size={15} />} onClick={onMap}>
                {t('studio.memoTemplates.mapping')}
              </Menu.Item>
              <Menu.Item leftSection={<IconPencil size={15} />} onClick={onEdit}>
                {t('studio.memoTemplates.edit')}
              </Menu.Item>
              {!tpl.isDefault && tpl.active && (
                <Menu.Item leftSection={<IconStar size={15} />} onClick={onDefault}>
                  {t('studio.memoTemplates.makeDefault')}
                </Menu.Item>
              )}
              <FileButton accept={DOCX} onChange={(f) => f && onReplace(f)}>
                {(props) => (
                  <Menu.Item {...props} leftSection={<IconReplace size={15} />} closeMenuOnClick={false}>
                    {t('studio.memoTemplates.replace')}
                  </Menu.Item>
                )}
              </FileButton>
              <Menu.Item leftSection={<IconDownload size={15} />} onClick={() => void download()}>
                {t('studio.memoTemplates.download')}
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={onRemove}>
                {t('studio.memoTemplates.remove')}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
        <Group gap={6}>
          <Button variant="light" size="compact-sm" leftSection={<IconBookmark size={14} />} onClick={onMap}>
            {Object.keys(tpl.fieldMap ?? {}).length
              ? t('studio.memoTemplates.mappedBadge', { count: Object.keys(tpl.fieldMap).length })
              : t('studio.memoTemplates.mapping')}
          </Button>
        </Group>
        <Group gap={6}>
          <Text size="sm" c="var(--app-text-muted)">
            {t('studio.memoTemplates.for')}
          </Text>
          {tpl.unitIds.length === 0 ? (
            <Badge variant="default">{t('studio.memoTemplates.everyone')}</Badge>
          ) : (
            tpl.unitIds.map((id) => (
              <Badge key={id} variant="default">
                {unitName(id)}
              </Badge>
            ))
          )}
        </Group>
        <Group justify="space-between">
          {tpl.isDefault ? (
            <Text size="sm" c="dimmed">
              {t('studio.memoTemplates.alwaysActive')}
            </Text>
          ) : (
            <Switch
              checked={tpl.active}
              onChange={(e) => onActive(e.currentTarget.checked)}
              disabled={busy === `on-${tpl.id}`}
              label={t('studio.memoTemplates.active')}
            />
          )}
          <Button component={Link} to="/services/internal-memo" variant="subtle" size="compact-sm" leftSection={<IconFilePlus size={15} />}>
            {t('studio.settings.memoTemplateTry')}
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}

function EditTemplate({
  tpl,
  onClose,
  onSave,
  saving,
}: {
  tpl: MemoTemplate;
  onClose: () => void;
  onSave: (body: { name: string; nameAr: string | null; unitIds: string[] }) => void;
  saving: boolean;
}) {
  const { t, i18n } = useTranslation();
  const units = useCtsUnits();
  const [name, setName] = useState(tpl.name);
  const [nameAr, setNameAr] = useState(tpl.nameAr ?? '');
  const [unitIds, setUnitIds] = useState(tpl.unitIds);
  return (
    <Modal opened onClose={onClose} title={t('studio.memoTemplates.edit')} size="md">
      <Stack>
        <TextInput label={t('studio.memoTemplates.nameEn')} required value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={120} />
        <TextInput label={t('studio.memoTemplates.nameAr')} value={nameAr} onChange={(e) => setNameAr(e.currentTarget.value)} maxLength={120} dir="rtl" />
        <MultiSelect
          label={t('studio.memoTemplates.departments')}
          description={t('studio.memoTemplates.departmentsHint')}
          placeholder={unitIds.length ? undefined : t('studio.memoTemplates.everyone')}
          searchable
          value={unitIds}
          onChange={setUnitIds}
          data={(units.data ?? []).map((u) => ({ value: u.id, label: (i18n.language === 'ar' && u.nameAr) || u.name }))}
          comboboxProps={{ withinPortal: true }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button disabled={!name.trim()} loading={saving} onClick={() => onSave({ name: name.trim(), nameAr: nameAr.trim() || null, unitIds })}>
            {t('studio.common.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
