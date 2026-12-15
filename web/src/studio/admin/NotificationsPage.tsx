import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPlus, IconRestore, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { LinkList } from '../../components/LinkList';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import type { StudioApp } from '../api';
import { ExpressionInput, GroupPicker } from '../components';
import classes from '../Studio.module.css';
import { Muted } from './AdminShared';

type Channel = 'email' | 'teams';
interface Body {
  locale: 'en' | 'ar';
  subject: string | null;
  body: string;
}
interface Template {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  description: string;
  eventType: string;
  sysClassName: string | null;
  channel: Channel;
  recipients: string[];
  condition: string | null;
  active: boolean;
  bodies: Body[];
}
interface Catalog {
  events: { type: string; fields: string[] }[];
  variables: string[];
  classes: { sysClassName: string; label: string; appCode: string }[];
}
interface LogEntry {
  id: string;
  channel: string;
  address: string;
  subject: string | null;
  status: 'queued' | 'sent' | 'failed' | 'dead' | 'skipped';
  error: string | null;
  createdAt: string;
  recipientName: string;
  templateName: string;
  taskNumber: string | null;
}

const STATUS_COLOR: Record<LogEntry['status'], string> = { queued: 'blue', sent: 'green', failed: 'yellow', dead: 'red', skipped: 'sand' };

function useCatalog() {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'notifications', 'catalog'], queryFn: () => api.get<Catalog>('/studio/notifications/catalog'), staleTime: 300_000 });
}

/** Messages the portal sends, per event, in both languages; and what was sent (the delivery log). */
export function NotificationsPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'log' ? 'log' : 'templates';
  const templates = useQuery({ queryKey: ['studio', 'notifications', 'templates'], queryFn: () => api.get<Template[]>('/studio/notifications/templates') });
  const catalog = useCatalog();
  const navigate = useNavigate();
  const apps = useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps') });
  // A request type shows as its module's name, in the reader's language.
  const classLabel = (c: string | null) => {
    if (!c) return t('studio.notifications.allTypes');
    const cls = catalog.data?.classes.find((x) => x.sysClassName === c);
    const app = apps.data?.find((a) => a.code === cls?.appCode);
    return (i18n.language === 'ar' && app?.nameAr) || app?.name || cls?.label || c;
  };
  const qc = useQueryClient();
  const [installing, setInstalling] = useState(false);
  // Each module ships default messages (English and Arabic); add the ones this organisation does not have.
  const installDefaults = async () => {
    setInstalling(true);
    try {
      const r = await api.post<{ added: string[] }>('/studio/notifications/defaults', {});
      await qc.invalidateQueries({ queryKey: ['studio', 'notifications', 'templates'] });
      notify(
        r.added.length ? t('studio.notifications.defaultsAdded', { count: r.added.length }) : t('studio.notifications.defaultsNone'),
        r.added.length ? 'green' : undefined,
      );
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setInstalling(false);
    }
  };
  const groups = new Map<string, Template[]>();
  for (const tpl of templates.data ?? []) groups.set(classLabel(tpl.sysClassName), [...(groups.get(classLabel(tpl.sysClassName)) ?? []), tpl]);
  return (
    <>
      <PageHeader
        back={{ to: '/studio', label: t('studio.title') }}
        title={t('studio.notifications.title')}
        subtitle={t('studio.notifications.subtitle')}
        actions={
          <Group gap="sm">
            <Button variant="default" leftSection={<IconRestore size={18} />} loading={installing} onClick={() => void installDefaults()}>
              {t('studio.notifications.addDefaults')}
            </Button>
            <Button leftSection={<IconPlus size={18} />} onClick={() => navigate('/studio/notifications/new')}>
              {t('studio.notifications.new')}
            </Button>
          </Group>
        }
      />
      <Tabs value={tab} onChange={(v) => setParams(v === 'log' ? { tab: 'log' } : {}, { replace: true })}>
        <Tabs.List mb="md">
          <Tabs.Tab value="templates">{t('studio.notifications.templates')}</Tabs.Tab>
          <Tabs.Tab value="log">{t('studio.notifications.log')}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="templates">
          <QueryState isLoading={templates.isLoading} error={templates.error} retry={() => void templates.refetch()}>
            {templates.data?.length === 0 ? (
              <EmptyState title={t('studio.notifications.empty')} />
            ) : (
              <Stack gap="md">
                {[...groups.entries()].map(([label, list]) => (
                  <Card key={label} className={classes.panel} padding={0}>
                    <Text fw={600} px="md" pt="sm" pb={4}>
                      {label}
                    </Text>
                    <LinkList
                      label={label}
                      rows={list.map((x) => ({
                        key: x.id,
                        href: `/studio/notifications/${x.id}`,
                        title: (i18n.language === 'ar' && x.nameAr) || x.name,
                        meta: [
                          t(`studio.notifications.event.${x.eventType}`, x.eventType),
                          x.recipients.map((r) => t(`studio.notifications.to.${r.split(':')[0]}`)).join(', '),
                        ],
                        trail: (
                          <>
                            <Badge variant="light" color={x.channel === 'teams' ? 'violet' : 'blue'}>
                              {t(`studio.notifications.channel.${x.channel}`)}
                            </Badge>
                            {!x.active && (
                              <Badge variant="light" color="sand">
                                {t('studio.notifications.off')}
                              </Badge>
                            )}
                          </>
                        ),
                      }))}
                    />
                  </Card>
                ))}
              </Stack>
            )}
          </QueryState>
        </Tabs.Panel>
        <Tabs.Panel value="log">{tab === 'log' && <DeliveryLog />}</Tabs.Panel>
      </Tabs>
    </>
  );
}

function DeliveryLog() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['studio', 'notifications', 'log', status],
    queryFn: () => api.get<LogEntry[]>('/studio/notifications/log', { status: status || undefined, limit: 100 }),
  });
  return (
    <Card className={classes.panel}>
      <Stack gap="sm">
        <SegmentedControl
          value={status}
          onChange={setStatus}
          data={[
            { value: '', label: t('studio.notifications.all') },
            { value: 'sent', label: t('studio.notifications.status.sent') },
            { value: 'dead', label: t('studio.notifications.status.dead') },
            { value: 'skipped', label: t('studio.notifications.status.skipped') },
          ]}
          w="fit-content"
        />
        <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
          {q.data?.length === 0 ? (
            <EmptyState title={t('studio.notifications.logEmpty')} />
          ) : (
            <Table.ScrollContainer minWidth={640}>
              <Table verticalSpacing="sm" striped aria-label={t('studio.notifications.log')}>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('studio.notifications.when')}</Table.Th>
                    <Table.Th>{t('studio.notifications.toWhom')}</Table.Th>
                    <Table.Th>{t('studio.notifications.message')}</Table.Th>
                    <Table.Th>{t('studio.notifications.statusLabel')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {q.data?.map((m) => (
                    <Table.Tr key={m.id}>
                      <Table.Td>
                        <Text size="sm">{formatDateTime(m.createdAt, i18n.language)}</Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm">
                          <bdi>{m.recipientName}</bdi>
                        </Text>
                        <Text size="xs" c="var(--app-text-muted)">
                          {t(`studio.notifications.channel.${m.channel}`, m.channel)}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm" lineClamp={1}>
                          <bdi>{m.subject ?? m.templateName}</bdi>
                        </Text>
                        <Text size="xs" c="var(--app-text-muted)">
                          {m.taskNumber}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Badge variant="light" color={STATUS_COLOR[m.status]}>
                          {t(`studio.notifications.status.${m.status}`)}
                        </Badge>
                        {m.error && (
                          <Text size="xs" c="red">
                            {m.error}
                          </Text>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </QueryState>
      </Stack>
    </Card>
  );
}

const BLANK: Omit<Template, 'id'> = {
  code: '',
  name: '',
  nameAr: '',
  description: '',
  eventType: 'approval.completed.v1',
  sysClassName: null,
  channel: 'email',
  recipients: ['requester'],
  condition: null,
  active: true,
  bodies: [
    { locale: 'en', subject: '', body: '' },
    { locale: 'ar', subject: '', body: '' },
  ],
};

/** One template: when it is sent, to whom, by which channel, and its text in English and Arabic. */
export function NotificationEditorPage() {
  const { id = 'new' } = useParams();
  const { api } = useSession();
  const q = useQuery({
    queryKey: ['studio', 'notifications', 'template', id],
    queryFn: () => api.get<Template>(`/studio/notifications/templates/${id}`),
    enabled: id !== 'new',
  });
  const catalog = useCatalog();
  if (id !== 'new' && !q.data)
    return (
      <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        {null}
      </QueryState>
    );
  if (!catalog.data)
    return (
      <QueryState isLoading={catalog.isLoading} error={catalog.error} retry={() => void catalog.refetch()}>
        {null}
      </QueryState>
    );
  return <Editor key={id} initial={q.data ?? { ...BLANK, id: '' }} catalog={catalog.data} />;
}

const withBoth = (bodies: Body[]): Body[] => (['en', 'ar'] as const).map((l) => bodies.find((b) => b.locale === l) ?? { locale: l, subject: '', body: '' });

function Editor({ initial, catalog }: { initial: Template; catalog: Catalog }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tpl, setTpl] = useState<Template>({ ...initial, bodies: withBoth(initial.bodies) });
  const [lang, setLang] = useState<'en' | 'ar'>('en');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ locale: string; subject: string | null; body: string }[] | null>(null);
  const set = (p: Partial<Template>) => setTpl((x) => ({ ...x, ...p }));
  const fields = catalog.events.find((e) => e.type === tpl.eventType)?.fields ?? [];
  const variables = [...catalog.variables, ...fields.map((f) => `event.${f}`)];
  const body = tpl.bodies.find((b) => b.locale === lang)!;
  const setBody = (p: Partial<Body>) => set({ bodies: tpl.bodies.map((b) => (b.locale === lang ? { ...b, ...p } : b)) });
  const toggle = (r: string, on: boolean) => set({ recipients: on ? [...tpl.recipients, r] : tpl.recipients.filter((x) => x !== r) });
  const groups = tpl.recipients.filter((r) => r.startsWith('group:'));
  const payload = () => ({
    code: tpl.code || `custom.${Date.now().toString(36)}`,
    name: tpl.name,
    nameAr: tpl.nameAr || null,
    description: tpl.description,
    eventType: tpl.eventType,
    sysClassName: tpl.sysClassName,
    channel: tpl.channel,
    recipients: tpl.recipients,
    condition: tpl.condition?.trim() || null,
    active: tpl.active,
    bodies: tpl.bodies.filter((b) => b.body.trim()).map((b) => ({ locale: b.locale, subject: tpl.channel === 'email' ? b.subject : null, body: b.body })),
  });
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = tpl.id
        ? await api.put<Template>(`/studio/notifications/templates/${tpl.id}`, payload())
        : await api.post<Template>('/studio/notifications/templates', payload());
      notify(t('studio.notifications.saved'), 'green');
      await qc.invalidateQueries({ queryKey: ['studio', 'notifications'] });
      if (!tpl.id) navigate(`/studio/notifications/${saved.id}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const showPreview = async () => {
    try {
      setPreview(await api.post('/studio/notifications/preview', { channel: tpl.channel, bodies: payload().bodies }));
    } catch (e) {
      setError(errorMessage(e, t));
    }
  };
  return (
    <>
      <PageHeader
        back={{ to: '/studio/notifications', label: t('studio.notifications.title') }}
        title={tpl.id ? tpl.name || t('studio.notifications.untitled') : t('studio.notifications.new')}
        actions={<Switch label={t('studio.notifications.on')} checked={tpl.active} onChange={(e) => set({ active: e.currentTarget.checked })} />}
      />
      <div className={classes.adminGrid}>
        <Card className={classes.panel}>
          <Stack gap="sm">
            <Title order={2} size="h4">
              {t('studio.notifications.whenTitle')}
            </Title>
            <TextInput label={t('studio.notifications.name')} value={tpl.name} onChange={(e) => set({ name: e.currentTarget.value })} required />
            <TextInput
              label={t('studio.notifications.nameAr')}
              value={tpl.nameAr ?? ''}
              onChange={(e) => set({ nameAr: e.currentTarget.value })}
              dir="rtl"
              lang="ar"
            />
            <Select
              label={t('studio.notifications.eventLabel')}
              data={catalog.events.map((e) => ({ value: e.type, label: t(`studio.notifications.event.${e.type}`, e.type) }))}
              value={tpl.eventType}
              onChange={(v) => v && set({ eventType: v })}
              allowDeselect={false}
            />
            <Select
              label={t('studio.notifications.requestType')}
              data={[{ value: '', label: t('studio.notifications.allTypes') }, ...catalog.classes.map((c) => ({ value: c.sysClassName, label: c.label }))]}
              value={tpl.sysClassName ?? ''}
              onChange={(v) => set({ sysClassName: v || null })}
              allowDeselect={false}
            />
            <ExpressionInput
              label={t('studio.notifications.condition')}
              description={
                fields.length
                  ? t('studio.notifications.conditionHelp', { fields: [...fields, 'state', 'priority'].join(', ') })
                  : t('studio.notifications.conditionHelpNone')
              }
              value={tpl.condition ?? ''}
              onChange={(v) => set({ condition: v })}
              fields={[...fields, 'state', 'priority', 'class']}
            />
            <Checkbox.Group
              label={t('studio.notifications.recipients')}
              value={tpl.recipients.filter((r) => !r.includes(':'))}
              onChange={(v) => set({ recipients: [...v, ...groups] })}
            >
              <Group gap="md" mt={6}>
                {(['requester', 'approvers', 'assignee', 'watchers'] as const).map((r) => (
                  <Checkbox key={r} value={r} label={t(`studio.notifications.to.${r}`)} />
                ))}
              </Group>
            </Checkbox.Group>
            {groups.map((g) => (
              <Group key={g} gap="xs" align="flex-end" wrap="nowrap">
                <div style={{ flex: 1 }}>
                  <GroupPicker
                    label={t('studio.notifications.group')}
                    value={g.slice(6)}
                    onChange={(v) => set({ recipients: tpl.recipients.map((x) => (x === g ? `group:${v ?? ''}` : x)) })}
                  />
                </div>
                <ActionIcon variant="subtle" color="red" size="lg" aria-label={t('studio.common.remove')} onClick={() => toggle(g, false)}>
                  <IconTrash size={18} />
                </ActionIcon>
              </Group>
            ))}
            <Button
              variant="subtle"
              size="compact-sm"
              leftSection={<IconPlus size={14} />}
              className={classes.inlineAdd}
              onClick={() => set({ recipients: [...tpl.recipients, 'group:'] })}
            >
              {t('studio.notifications.addGroup')}
            </Button>
            <SegmentedControl
              value={tpl.channel}
              onChange={(v) => set({ channel: v as Channel })}
              data={[
                { value: 'email', label: t('studio.notifications.channel.email') },
                { value: 'teams', label: t('studio.notifications.channel.teams') },
              ]}
              w="fit-content"
              aria-label={t('studio.notifications.channelLabel')}
            />
          </Stack>
        </Card>
        <Card className={classes.panel}>
          <Stack gap="sm">
            <Title order={2} size="h4">
              {t('studio.notifications.textTitle')}
            </Title>
            <SegmentedControl
              value={lang}
              onChange={(v) => setLang(v as 'en' | 'ar')}
              data={[
                { value: 'en', label: 'English' },
                { value: 'ar', label: 'العربية' },
              ]}
              w="fit-content"
              aria-label={t('studio.notifications.language')}
            />
            {tpl.channel === 'email' && (
              <TextInput
                label={t('studio.notifications.subject')}
                value={body.subject ?? ''}
                onChange={(e) => setBody({ subject: e.currentTarget.value })}
                dir={lang === 'ar' ? 'rtl' : 'ltr'}
                lang={lang}
                required
              />
            )}
            <Textarea
              label={t('studio.notifications.body')}
              description={tpl.channel === 'email' ? t('studio.notifications.bodyHelpEmail') : t('studio.notifications.bodyHelpText')}
              value={body.body}
              onChange={(e) => setBody({ body: e.currentTarget.value })}
              dir={lang === 'ar' ? 'rtl' : 'ltr'}
              lang={lang}
              minRows={6}
              required={lang === 'en'}
            />
            <div>
              <Text size="sm" fw={500} mb={4}>
                {t('studio.notifications.insert')}
              </Text>
              <Group gap={6}>
                {variables.map((v) => (
                  <Button key={v} size="compact-xs" variant="light" color="sand" ff="monospace" onClick={() => setBody({ body: `${body.body}{{${v}}}` })}>
                    {v}
                  </Button>
                ))}
              </Group>
            </div>
            {preview && (
              <Stack gap="xs">
                {preview.map((p) => (
                  <Card key={p.locale} withBorder padding="sm" bg="var(--app-canvas)">
                    {p.subject && (
                      <Text fw={600} size="sm" dir={p.locale === 'ar' ? 'rtl' : 'ltr'}>
                        {p.subject}
                      </Text>
                    )}
                    {tpl.channel === 'email' ? (
                      <iframe
                        title={t('studio.notifications.previewOf', { lang: p.locale })}
                        sandbox=""
                        srcDoc={`<!doctype html><html lang="${p.locale}" dir="${p.locale === 'ar' ? 'rtl' : 'ltr'}"><meta charset="utf-8"><body style="font:15px/1.5 system-ui,sans-serif;margin:8px">${p.body}</body></html>`}
                        className={classes.previewFrame}
                      />
                    ) : (
                      <Text size="sm" dir={p.locale === 'ar' ? 'rtl' : 'ltr'}>
                        {p.body}
                      </Text>
                    )}
                  </Card>
                ))}
              </Stack>
            )}
          </Stack>
        </Card>
      </div>
      {error && (
        <Alert color="red" role="alert" mt="md">
          {error}
        </Alert>
      )}
      {!tpl.bodies.find((b) => b.locale === 'ar')?.body.trim() && <Muted>{t('studio.notifications.arabicMissing')}</Muted>}
      <Group justify="flex-end" gap="sm" mt="md">
        <Button variant="default" onClick={() => void showPreview()}>
          {t('studio.notifications.preview')}
        </Button>
        <Button onClick={() => void save()} loading={busy} disabled={!tpl.name.trim()}>
          {t('studio.notifications.save')}
        </Button>
      </Group>
    </>
  );
}
