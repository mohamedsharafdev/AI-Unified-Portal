import {
  Alert,
  Badge,
  Button,
  Card,
  CopyButton,
  FileButton,
  Grid,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
  VisuallyHidden,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconCheck,
  IconLanguage,
  IconX,
  IconDownload,
  IconEye,
  IconFileTypeDocx,
  IconPencil,
  IconSend,
  IconUpload,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type DragEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { useUserNames } from '../../components/useUserNames';
import type { DocLocale, TemplateDetail } from '../../features/documents/api';
import classes from '../../features/documents/Documents.module.css';
import { downloadFile } from '../../features/documents/download';
import { can } from '../api';
import { useStudioMe } from '../StudioHome';
import studio from '../Studio.module.css';

const TEXT = 'text:';

/**
 * A Word template of a service: upload the .docx, choose what fills each {{placeholder}}, and
 * whether the approvals table (signatures and stamps) is added at the end. Someone else publishes it.
 */
export function TemplatePage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { api } = useSession();
  const q = useQuery({ queryKey: ['studio', 'template', id], queryFn: () => api.get<TemplateDetail>(`/studio/documents/templates/${id}`), staleTime: 0 });
  const c = q.data ? (q.data.draft ?? q.data.published) : null;
  // The editor starts again from what was saved whenever the saved version changes.
  const key = c ? [c.id, c.fileName, c.locale, c.signatureTable, c.stamps, JSON.stringify(c.mapping)].join('|') : 'none';
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('documents.studio.notFound')}>
      {q.data && <TemplateEditor key={key} d={q.data} />}
    </QueryState>
  );
}

function TemplateEditor({ d }: { d: TemplateDetail }) {
  const { t, i18n } = useTranslation();
  const { app = '', code = '', id = '' } = useParams();
  const { api, language } = useSession();
  const qc = useQueryClient();
  const me = useStudioMe();
  const designer = can(me.data, 'designer', app);
  const publisher = can(me.data, 'publisher', app);
  const draft = d.draft ?? null;
  const current = draft ?? d.published ?? null;
  const editable = designer && !!draft;

  const [mapping, setMapping] = useState<Record<string, string>>(current?.mapping ?? {});
  const [signatureTable, setSignatureTable] = useState(current?.signatureTable ?? true);
  const [stamps, setStamps] = useState(current?.stamps ?? true);
  const [locale, setLocale] = useState<DocLocale>(current?.locale ?? d.locale);
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const nameOf = useUserNames(d.history.flatMap((v) => [v.createdBy, v.publishedBy]));

  const dirty =
    !!draft &&
    (JSON.stringify(mapping) !== JSON.stringify(draft.mapping) ||
      signatureTable !== draft.signatureTable ||
      stamps !== draft.stamps ||
      locale !== draft.locale);
  const unmapped = (current?.placeholders ?? []).filter((p) => !mapping[p]);

  const set = (next: TemplateDetail) => {
    qc.setQueryData(['studio', 'template', id], next);
    void qc.invalidateQueries({ queryKey: ['studio', 'documents', app, code] });
  };
  const run = async (what: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    try {
      await fn();
      if (done) notify(done, 'green');
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(null);
    }
  };

  const upload = (file: File | null) => {
    if (!file) return;
    if (!/\.docx$/i.test(file.name)) return notify(t('documents.studio.onlyDocx'), 'red');
    void run(
      'upload',
      async () =>
        set(
          await api.putFile<TemplateDetail>(
            `/studio/documents/templates/${id}/draft/file?fileName=${encodeURIComponent(file.name)}`,
            new Blob([file], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
          ),
        ),
      t('documents.studio.uploaded'),
    );
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (editable || (designer && !draft)) upload(e.dataTransfer.files[0] ?? null);
  };
  const save = () =>
    run(
      'save',
      async () => set(await api.put<TemplateDetail>(`/studio/documents/templates/${id}/draft`, { mapping, signatureTable, stamps, locale })),
      t('documents.studio.saved'),
    );
  const startDraft = () => run('edit', async () => set(await api.post<TemplateDetail>(`/studio/documents/templates/${id}/draft`)));
  const publish = () =>
    run('publish', async () => set(await api.post<TemplateDetail>(`/studio/documents/templates/${id}/publish`)), t('documents.studio.published'));
  const sample = async () => {
    if (dirty) await save();
    await run('sample', () => downloadFile(api, `/studio/documents/versions/${current!.id}/sample`));
  };

  const fieldLabel = (f: TemplateDetail['fields'][number]) => (i18n.language === 'ar' && f.label.ar) || f.label.en;
  const sourceData = useMemo(() => {
    const req = d.sources.filter((s) => s.startsWith('request.') || s === 'today');
    const person = d.sources.filter((s) => s.startsWith('requester.'));
    return [
      {
        group: t('documents.studio.groupForm'),
        items: d.fields.filter((f) => f.type !== 'attachment').map((f) => ({ value: `field:${f.key}`, label: fieldLabel(f) })),
      },
      { group: t('documents.studio.groupRequest'), items: req.map((s) => ({ value: s, label: t(`documents.source.${s}`) })) },
      { group: t('documents.studio.groupRequester'), items: person.map((s) => ({ value: s, label: t(`documents.source.${s}`) })) },
      { group: t('documents.studio.groupOther'), items: [{ value: TEXT, label: t('documents.studio.fixedText') }] },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, i18n.language]);

  const sourceLabel = (v: string) => sourceData.flatMap((g) => g.items).find((i) => i.value === v)?.label ?? v;

  const status = draft ? (
    <Badge color="brand" variant="light">
      {t('documents.studio.draftV', { n: draft.versionNo })}
    </Badge>
  ) : d.published ? (
    <Badge color="green" variant="light">
      {t('documents.studio.inUse', { n: d.published.versionNo })}
    </Badge>
  ) : (
    <Badge color="yellow" variant="light">
      {t('documents.studio.noFile')}
    </Badge>
  );

  return (
    <>
      <PageHeader
        back={{ to: `/studio/apps/${app}/services/${code}`, label: t('documents.studio.backToService') }}
        eyebrow={status}
        title={<bdi>{(i18n.language === 'ar' && d.nameAr) || d.name}</bdi>}
        subtitle={t('documents.studio.pageSubtitle', { tags: '{{ }}' })}
        actions={
          <>
            {current && (
              <Button variant="default" leftSection={<IconEye size={16} />} loading={busy === 'sample'} onClick={() => void sample()}>
                {t('documents.studio.sample')}
              </Button>
            )}
            {designer && !draft && d.published && (
              <Button leftSection={<IconPencil size={16} />} loading={busy === 'edit'} onClick={() => void startDraft()}>
                {t('documents.studio.edit')}
              </Button>
            )}
            {editable && (
              <Button variant={publisher ? 'default' : 'filled'} loading={busy === 'save'} disabled={!dirty} onClick={() => void save()}>
                {t('documents.studio.save')}
              </Button>
            )}
            {publisher && draft && (
              <Tooltip label={unmapped.length ? t('documents.studio.unmappedHint', { count: unmapped.length }) : t('documents.studio.publishHint')} withArrow>
                <Button leftSection={<IconSend size={16} />} loading={busy === 'publish'} disabled={dirty} onClick={() => void publish()}>
                  {t('documents.studio.publish')}
                </Button>
              </Tooltip>
            )}
          </>
        }
      />
      <Grid gap="lg">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Stack gap="lg">
            <Card className={studio.panel} padding="lg">
              <Title order={2} size="h4" mb="sm">
                {t('documents.studio.fileTitle')}
              </Title>
              <div
                className={classes.drop}
                data-over={over || undefined}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(true);
                }}
                onDragLeave={() => setOver(false)}
                onDrop={onDrop}
              >
                <span className={classes.docIcon} aria-hidden>
                  <IconFileTypeDocx size={20} stroke={1.6} />
                </span>
                <Stack gap={2} style={{ flex: 1 }} miw={0}>
                  {current ? (
                    <>
                      <Text fw={600} truncate>
                        <bdi>{current.fileName}</bdi>
                      </Text>
                      <Text size="xs" c="var(--app-text-muted)">
                        {t('documents.studio.placeholdersFound', { count: current.placeholders.length })}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text fw={600}>{t('documents.studio.dropTitle')}</Text>
                      <Text size="xs" c="var(--app-text-muted)">
                        {t('documents.studio.dropHint')}
                      </Text>
                    </>
                  )}
                </Stack>
                {current && (
                  <Button
                    variant="subtle"
                    leftSection={<IconDownload size={16} />}
                    onClick={() => void run('file', () => downloadFile(api, `/studio/documents/versions/${current.id}/file`))}
                  >
                    {t('documents.studio.downloadFile')}
                  </Button>
                )}
                {designer && (draft || !d.published) && (
                  <FileButton accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={upload}>
                    {(props) => (
                      <Button {...props} variant="default" leftSection={<IconUpload size={16} />} loading={busy === 'upload'}>
                        {current ? t('documents.studio.replaceFile') : t('documents.studio.uploadFile')}
                      </Button>
                    )}
                  </FileButton>
                )}
              </div>
            </Card>

            {current && (
              <Card className={studio.panel} padding="lg">
                <Group justify="space-between" mb={4}>
                  <Title order={2} size="h4">
                    {t('documents.studio.mapTitle')}
                  </Title>
                  {unmapped.length > 0 ? (
                    <Badge color="yellow" variant="light" leftSection={<IconAlertTriangle size={12} />}>
                      {t('documents.studio.unmapped', { count: unmapped.length })}
                    </Badge>
                  ) : (
                    current.placeholders.length > 0 && (
                      <Badge color="green" variant="light" leftSection={<IconCheck size={12} />}>
                        {t('documents.studio.allMapped')}
                      </Badge>
                    )
                  )}
                </Group>
                <Text size="sm" c="var(--app-text-muted)" mb="sm">
                  {t('documents.studio.mapHint')}
                </Text>
                {current.placeholders.length === 0 ? (
                  <Alert variant="light" color="yellow">
                    {t('documents.studio.noPlaceholders', { tags: '{{ }}' })}
                  </Alert>
                ) : (
                  current.placeholders.map((p) => {
                    const v = mapping[p] ?? '';
                    const isText = v.startsWith(TEXT);
                    return (
                      <div key={p} className={classes.mapRow}>
                        <Text className={classes.tag}>{`{{${p}}}`}</Text>
                        {editable ? (
                          <Stack gap={6}>
                            <Select
                              aria-label={t('documents.studio.fillWith', { tag: `{{${p}}}` })}
                              placeholder={t('documents.studio.leaveEmpty')}
                              data={sourceData}
                              value={isText ? TEXT : v || null}
                              onChange={(nv) => setMapping((m) => ({ ...m, [p]: nv ?? '' }))}
                              searchable
                              clearable
                              disabled={!editable}
                              nothingFoundMessage={t('documents.studio.nothingFound')}
                            />
                            {isText && (
                              <TextInput
                                aria-label={t('documents.studio.fixedText')}
                                placeholder={t('documents.studio.fixedTextPlaceholder')}
                                value={v.slice(TEXT.length)}
                                onChange={(e) => {
                                  const text = e.currentTarget.value;
                                  setMapping((m) => ({ ...m, [p]: TEXT + text }));
                                }}
                                disabled={!editable}
                              />
                            )}
                          </Stack>
                        ) : (
                          <Text size="sm" fw={v ? 500 : 400} c={v ? undefined : 'var(--app-text-muted)'}>
                            {isText ? `${t('documents.studio.fixedText')}: «${v.slice(TEXT.length)}»` : v ? sourceLabel(v) : t('documents.studio.leaveEmpty')}
                          </Text>
                        )}
                      </div>
                    );
                  })
                )}
              </Card>
            )}

            {current && (
              <Card className={studio.panel} padding="lg">
                <Title order={2} size="h4" mb="sm">
                  {t('documents.studio.optionsTitle')}
                </Title>
                <Stack gap="md">
                  {editable ? (
                    <>
                      <Stack gap={4}>
                        <Text size="sm" fw={500}>
                          {t('documents.studio.language')}
                        </Text>
                        <SegmentedControl
                          value={locale}
                          onChange={(v) => setLocale(v as DocLocale)}
                          disabled={!editable}
                          data={[
                            { value: 'ar', label: 'العربية' },
                            { value: 'en', label: 'English' },
                          ]}
                          style={{ alignSelf: 'flex-start' }}
                        />
                        <Text size="xs" c="var(--app-text-muted)">
                          {t('documents.studio.languageUse')}
                        </Text>
                      </Stack>
                      <Switch
                        checked={signatureTable}
                        onChange={(e) => setSignatureTable(e.currentTarget.checked)}
                        disabled={!editable}
                        label={t('documents.studio.signatureTable')}
                        description={t('documents.studio.signatureTableHint')}
                      />
                      <Switch
                        checked={stamps && signatureTable}
                        onChange={(e) => setStamps(e.currentTarget.checked)}
                        disabled={!editable || !signatureTable}
                        label={t('documents.studio.stamps')}
                        description={t('documents.studio.stampsHint')}
                      />
                    </>
                  ) : (
                    <ul className={classes.facts}>
                      <li>
                        <IconLanguage size={16} aria-hidden />
                        {t('documents.studio.language')}: <b>{locale === 'ar' ? 'العربية' : 'English'}</b>
                      </li>
                      {[
                        [signatureTable, t('documents.studio.signatureTable')],
                        [signatureTable && stamps, t('documents.studio.stamps')],
                      ].map(([on, label]) => (
                        <li key={String(label)} data-off={on ? undefined : true}>
                          {on ? <IconCheck size={16} aria-hidden /> : <IconX size={16} aria-hidden />}
                          {label}
                          <VisuallyHidden>{on ? t('documents.studio.yes') : t('documents.studio.no')}</VisuallyHidden>
                        </li>
                      ))}
                    </ul>
                  )}
                  {signatureTable && <TablePreview locale={locale} stamps={stamps} />}
                </Stack>
              </Card>
            )}
            {editable && (
              <Group justify="space-between">
                <ConfirmAction
                  label={t('documents.studio.discard')}
                  title={t('documents.studio.discardTitle')}
                  message={t('documents.studio.discardMessage')}
                  confirmLabel={t('documents.studio.discard')}
                  cancelLabel={t('app.cancel')}
                  onConfirm={async () =>
                    set(await api.delete(`/studio/documents/templates/${id}/draft`).then(() => api.get<TemplateDetail>(`/studio/documents/templates/${id}`)))
                  }
                />
                {dirty && (
                  <Text size="sm" c="var(--app-text-muted)">
                    {t('documents.studio.unsaved')}
                  </Text>
                )}
              </Group>
            )}
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Stack gap="lg">
            <TagHelp detail={d} />
            <Card className={studio.panel} padding="lg">
              <Title order={2} size="h4" mb="sm">
                {t('documents.studio.versions')}
              </Title>
              {d.history.length === 0 ? (
                <Text size="sm" c="var(--app-text-muted)">
                  {t('documents.studio.noVersions')}
                </Text>
              ) : (
                <Stack gap="sm">
                  {d.history.map((v) => (
                    <Group key={v.id} justify="space-between" wrap="nowrap" align="flex-start">
                      <Stack gap={0} miw={0}>
                        <Text size="sm" fw={500}>
                          {t('documents.studio.versionN', { n: v.versionNo })} · {t(`documents.studio.status.${v.status}`)}
                        </Text>
                        <Text size="xs" c="var(--app-text-muted)">
                          {t('documents.studio.madeBy', { name: nameOf(v.createdBy), date: formatDateTime(v.createdAt, language) })}
                        </Text>
                        {v.publishedBy && (
                          <Text size="xs" c="var(--app-text-muted)">
                            {t('documents.studio.publishedBy', { name: nameOf(v.publishedBy), date: formatDateTime(v.publishedAt, language) })}
                          </Text>
                        )}
                      </Stack>
                    </Group>
                  ))}
                </Stack>
              )}
              {publisher && d.published && (
                <Switch
                  mt="md"
                  checked={d.active}
                  onChange={(e) => {
                    const active = e.currentTarget.checked;
                    void run('active', async () => set(await api.put<TemplateDetail>(`/studio/documents/templates/${id}/active`, { active })));
                  }}
                  label={t('documents.studio.active')}
                  description={t('documents.studio.activeHint')}
                />
              )}
            </Card>
          </Stack>
        </Grid.Col>
      </Grid>
    </>
  );
}

/** How to write the Word file: the tags to type, click to copy. */
function TagHelp({ detail }: { detail: TemplateDetail }) {
  const { t, i18n } = useTranslation();
  const tag = (key: string, label: string) => (
    <CopyButton key={key} value={`{{${key}}}`} timeout={1500}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? t('documents.studio.copied') : label} withArrow>
          <UnstyledButton onClick={copy} aria-label={t('documents.studio.copyTag', { label, tag: `{{${key}}}` })}>
            <Badge variant={copied ? 'filled' : 'light'} color={copied ? 'green' : 'gray'} className={classes.tag} tt="none" style={{ cursor: 'pointer' }}>
              {`{{${key}}}`}
            </Badge>
          </UnstyledButton>
        </Tooltip>
      )}
    </CopyButton>
  );
  return (
    <Card className={studio.panel} padding="lg">
      <Title order={2} size="h4" mb={4}>
        {t('documents.studio.howTitle')}
      </Title>
      <Text size="sm" c="var(--app-text-muted)" mb="sm">
        {t('documents.studio.howHint')}
      </Text>
      <Text size="xs" fw={600} c="var(--app-text-muted)" tt="uppercase" mb={6}>
        {t('documents.studio.groupForm')}
      </Text>
      <div className={classes.tagList}>
        {detail.fields.filter((f) => f.type !== 'attachment').map((f) => tag(f.key, (i18n.language === 'ar' && f.label.ar) || f.label.en))}
      </div>
      <Text size="xs" fw={600} c="var(--app-text-muted)" tt="uppercase" mt="md" mb={6}>
        {t('documents.studio.groupRequest')}
      </Text>
      <div className={classes.tagList}>{detail.sources.map((s) => tag(s, t(`documents.source.${s}`)))}</div>
    </Card>
  );
}

/** What the approvals table at the end of the document looks like. */
function TablePreview({ locale, stamps }: { locale: DocLocale; stamps: boolean }) {
  const { t } = useTranslation();
  const tt = (k: string) => t(`documents.table.${k}`, { lng: locale });
  const cols = ['stage', 'name', 'department', 'signature', ...(stamps ? ['stamp'] : []), 'date', 'time'];
  return (
    <div dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale} className={classes.tablePreview} aria-label={t('documents.studio.tablePreview')}>
      <Text size="sm" fw={700} mb={6}>
        {tt('title')}
      </Text>
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{tt(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>{tt('sampleStage')}</td>
            <td>
              <b>{tt('sampleName')}</b>
            </td>
            <td>{tt('sampleDept')}</td>
            <td className={classes.sigCell}>{tt('sampleName').split(' ')[0]}</td>
            {stamps && (
              <td>
                <span className={classes.stampDot} />
              </td>
            )}
            <td>10/12/2026</td>
            <td>09:15</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
