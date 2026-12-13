import { Alert, Badge, Button, Card, Collapse, Group, Menu, Modal, Select, Stack, Table, Text, Textarea, TextInput, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconAlertTriangle,
  IconChecks,
  IconChevronDown,
  IconCircleCheck,
  IconCircleX,
  IconFileDescription,
  IconGitBranch,
  IconListDetails,
  IconPencil,
  IconPlayerPlay,
  IconPlus,
  IconSend,
  IconTrash,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { ApiClient } from '../api/client';
import { formatDateTime, localized } from '../app/format';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { ConfirmAction } from '../components/ConfirmAction';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { useUserNames } from '../components/useUserNames';
import { type FormValues, SmartForm } from '../features/service/SmartForm';
import { UserPicker } from '../features/service/UserPicker';
import {
  can,
  changeRef,
  type ChangeItem,
  type ChangeRequest,
  type FormVersion,
  type ItemKind,
  type ServiceSummary,
  type StudioApp,
  type TestRunResult,
  type WorkflowVersion,
} from './api';
import { useApp } from './AppPage';
import { ChangeBadge, DiffList } from './components';
import { normalizeForm } from './formModel';
import { typeSettingsEditor } from './registry';
import { useStudioMe } from './StudioHome';
import classes from './Studio.module.css';

const KIND_ICON: Record<ItemKind, ReactNode> = {
  form: <IconFileDescription size={18} />,
  approval: <IconGitBranch size={18} />,
  service: <IconListDetails size={18} />,
};

export function useChange(id: string) {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'change', id], queryFn: () => api.get<ChangeRequest>(`/studio/changes/${id}`), staleTime: 0 });
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/**
 * A change request: the drafts it holds (forms, workflows, services) with their
 * differences from what is published, automatic validation, a test run, and the
 * review (submit, publish by someone else, reject with a reason, back to draft).
 */
export function ChangePage() {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams();
  const { api, me: user } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = useChange(id);
  const c = q.data;
  const me = useStudioMe();
  const app = useApp(c?.appCode ?? '');
  const nameOf = useUserNames([c?.createdBy, c?.reviewedBy, ...(c?.items.map((i) => i.addedBy) ?? [])]);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState<ItemKind | 'copy-form' | 'copy-approval' | null>(null);

  // Arriving from "New service": the add-service dialog opens straight away.
  const autoAdd = params.get('add') === 'service' && c?.status === 'draft' && c.items.length === 0;
  const dialog = adding ?? (autoAdd ? 'service' : null);
  const closeDialog = () => {
    setAdding(null);
    if (params.has('add')) setParams({}, { replace: true });
  };

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['studio'] });
  };
  const act = async (name: string, path: string, body: unknown = {}, done?: string) => {
    setError(null);
    setBusy(name);
    try {
      await api.post(`/studio/changes/${id}/${path}`, body);
      if (done) notify(done, 'green');
      await refresh();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };

  const designer = can(me.data, 'designer', c?.appCode);
  const publisher = can(me.data, 'publisher', c?.appCode);
  const editable = !!c && designer && c.status === 'draft';
  const isAuthor = !!c && (c.createdBy === user.id || c.items.some((i) => i.addedBy === user.id));

  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('studio.change.notFound')}>
      {c && (
        <>
          <PageHeader
            back={{ to: `/studio/apps/${c.appCode}?tab=changes`, label: (i18n.language === 'ar' && app.data?.nameAr) || app.data?.name || c.appCode }}
            eyebrow={
              <Group gap="sm" component="span">
                <Text span ff="monospace" size="sm">
                  {changeRef(c.id)}
                </Text>
                <ChangeBadge status={c.status} />
              </Group>
            }
            title={<bdi>{c.title}</bdi>}
            subtitle={t('studio.change.by', { name: nameOf(c.createdBy), date: formatDateTime(c.createdAt, i18n.language) })}
            actions={
              <Group gap="sm">
                {c.status === 'draft' && designer && (
                  <>
                    <Button
                      variant="default"
                      leftSection={<IconChecks size={18} />}
                      loading={busy === 'validate'}
                      onClick={() => void act('validate', 'validate', {}, t('studio.change.validated'))}
                    >
                      {t('studio.change.validate')}
                    </Button>
                    <Button
                      leftSection={<IconSend size={18} className={classes.flipRtl} />}
                      loading={busy === 'submit'}
                      onClick={() => void act('submit', 'submit', {}, t('studio.change.submitted'))}
                    >
                      {t('studio.change.submit')}
                    </Button>
                  </>
                )}
                {(c.status === 'in_review' || c.status === 'rejected') && designer && (
                  <Button variant="default" loading={busy === 'reopen'} onClick={() => void act('reopen', 'reopen')}>
                    {t('studio.change.reopen')}
                  </Button>
                )}
                {(c.status === 'draft' || c.status === 'rejected') && designer && (
                  <ConfirmAction
                    label={t('studio.change.withdraw')}
                    title={t('studio.change.withdrawTitle')}
                    message={t('studio.change.withdrawMessage')}
                    confirmLabel={t('studio.change.withdraw')}
                    cancelLabel={t('app.cancel')}
                    onConfirm={() => act('withdraw', 'withdraw')}
                    buttonProps={{ variant: 'subtle' }}
                  />
                )}
              </Group>
            }
          />
          <Stack gap="lg">
            {error && (
              <Alert color="red" icon={<IconAlertTriangle size={18} />} role="alert" withCloseButton onClose={() => setError(null)}>
                {error}
              </Alert>
            )}
            {c.reviewComment && (c.status === 'rejected' || c.status === 'published' || c.status === 'draft') && (
              <Alert
                color={c.status === 'published' ? 'green' : 'yellow'}
                title={t(c.status === 'published' ? 'studio.change.publishedBy' : 'studio.change.reviewNote', { name: nameOf(c.reviewedBy) })}
              >
                <bdi>{c.reviewComment}</bdi>
              </Alert>
            )}

            {c.status === 'in_review' && publisher && (
              <Card className={classes.panel} component="section" aria-labelledby="review-title">
                <Stack gap="sm">
                  <Title order={2} size="h3" id="review-title">
                    {t('studio.change.review')}
                  </Title>
                  {isAuthor ? (
                    <Text c="var(--app-text-muted)">{t('studio.change.makerChecker')}</Text>
                  ) : (
                    <>
                      <Textarea
                        label={t('studio.change.reviewComment')}
                        description={t('studio.change.reviewCommentHelp')}
                        value={comment}
                        onChange={(e) => setComment(e.currentTarget.value)}
                        maxLength={4000}
                      />
                      <Group gap="sm">
                        <Button
                          color="green"
                          leftSection={<IconCircleCheck size={18} />}
                          loading={busy === 'publish'}
                          onClick={() => void act('publish', 'publish', { comment }, t('studio.change.publishedNow'))}
                        >
                          {t('studio.change.publish')}
                        </Button>
                        <Button
                          color="red"
                          variant="light"
                          leftSection={<IconCircleX size={18} />}
                          loading={busy === 'reject'}
                          onClick={() =>
                            comment.trim()
                              ? void act('reject', 'reject', { comment }, t('studio.change.rejected'))
                              : setError(t('studio.change.rejectNeedsReason'))
                          }
                        >
                          {t('studio.change.reject')}
                        </Button>
                      </Group>
                    </>
                  )}
                </Stack>
              </Card>
            )}

            <Card className={classes.panel} component="section" aria-labelledby="items-title">
              <Group justify="space-between" mb="md">
                <Title order={2} size="h3" id="items-title">
                  {t('studio.change.items')}
                </Title>
                {editable && (
                  <Menu position="bottom-end" shadow="md">
                    <Menu.Target>
                      <Button variant="default" size="sm" leftSection={<IconPlus size={16} />} rightSection={<IconChevronDown size={14} />}>
                        {t('studio.change.add')}
                      </Button>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Label>{t('studio.change.addNew')}</Menu.Label>
                      <Menu.Item leftSection={KIND_ICON.service} onClick={() => setAdding('service')}>
                        {t('studio.kind.service')}
                      </Menu.Item>
                      <Menu.Item leftSection={KIND_ICON.form} onClick={() => setAdding('form')}>
                        {t('studio.kind.form')}
                      </Menu.Item>
                      <Menu.Item leftSection={KIND_ICON.approval} onClick={() => setAdding('approval')}>
                        {t('studio.kind.approval')}
                      </Menu.Item>
                      <Menu.Label>{t('studio.change.addExisting')}</Menu.Label>
                      <Menu.Item leftSection={KIND_ICON.form} onClick={() => setAdding('copy-form')}>
                        {t('studio.change.editForm')}
                      </Menu.Item>
                      <Menu.Item leftSection={KIND_ICON.approval} onClick={() => setAdding('copy-approval')}>
                        {t('studio.change.editWorkflow')}
                      </Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                )}
              </Group>
              {c.items.length === 0 ? (
                <EmptyState title={t('studio.change.empty')} hint={editable ? t('studio.change.emptyHint') : undefined} />
              ) : (
                <Stack gap="sm" component="ul" className={classes.fieldList}>
                  {c.items.map((it) => (
                    <ItemRow key={`${it.kind}-${it.versionId}`} change={c} item={it} editable={editable} onChanged={refresh} />
                  ))}
                </Stack>
              )}
            </Card>

            <ValidationCard change={c} />
            {c.items.some((i) => i.kind === 'service') && <TestRunCard change={c} />}
          </Stack>
          {dialog && (
            <AddItemModal
              change={c}
              app={app.data}
              kind={dialog}
              onClose={closeDialog}
              onAdded={(path) => {
                // Lists elsewhere in the Studio (services, forms, flows) now include what was added.
                void refresh();
                if (path) navigate(path);
              }}
            />
          )}
        </>
      )}
    </QueryState>
  );
}

function ItemRow({ change, item, editable, onChanged }: { change: ChangeRequest; item: ChangeItem; editable: boolean; onChanged: () => Promise<void> }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const [open, { toggle }] = useDisclosure(false);
  const remove = async () => {
    await api.delete(`/studio/changes/${change.id}/items/${item.kind}/${item.versionId}`);
    await onChanged();
  };
  return (
    <li>
      <Card padding="sm" className={classes.panel}>
        <Group justify="space-between" gap="sm" wrap="wrap">
          <Group gap="sm" wrap="nowrap" miw={0} style={{ flex: '1 1 16rem' }}>
            <Text c="var(--mantine-color-brand-text)" aria-hidden>
              {KIND_ICON[item.kind]}
            </Text>
            <Stack gap={0} miw={0}>
              <Text fw={500} truncate>
                <bdi>{item.content.name}</bdi>
              </Text>
              <Text size="xs" c="var(--app-text-muted)">
                {t(`studio.kind.${item.kind}`)} · <span className={classes.mono}>{item.code}</span> · v{item.versionNo}
                {' · '}
                {item.publishedVersionNo ? t('studio.change.changesTo', { n: item.publishedVersionNo }) : t('studio.change.isNew')}
              </Text>
            </Stack>
          </Group>
          <Group gap="xs">
            {item.diff.length > 0 && (
              <Button variant="subtle" size="compact-sm" onClick={toggle} aria-expanded={open}>
                {t('studio.change.diffCount', { count: item.diff.length })}
              </Button>
            )}
            <Button
              component={Link}
              to={item.kind === 'service' ? designPath(change.id, item.versionId) : `/studio/changes/${change.id}/${item.kind}/${item.versionId}`}
              variant={editable ? 'light' : 'subtle'}
              size="compact-sm"
              leftSection={editable ? <IconPencil size={14} /> : undefined}
            >
              {editable ? t('studio.common.edit') : t('studio.common.view')}
            </Button>
            {editable && (
              <ConfirmAction
                label={t('studio.common.remove')}
                title={t('studio.change.removeTitle')}
                message={t('studio.change.removeMessage', { name: item.content.name })}
                confirmLabel={t('studio.common.remove')}
                cancelLabel={t('app.cancel')}
                onConfirm={remove}
                icon={<IconTrash size={14} />}
                buttonProps={{ variant: 'subtle', size: 'compact-sm' }}
              />
            )}
          </Group>
        </Group>
        <Collapse expanded={open}>
          <div style={{ paddingTop: 8 }}>
            <DiffList diff={item.diff} />
          </div>
        </Collapse>
      </Card>
    </li>
  );
}

export function ValidationCard({ change }: { change: ChangeRequest }) {
  const { t, i18n } = useTranslation();
  const v = change.validation;
  return (
    <Card className={classes.panel} component="section" aria-labelledby="validation-title">
      <Group justify="space-between" mb="sm">
        <Title order={2} size="h3" id="validation-title">
          {t('studio.change.validation')}
        </Title>
        {v && (
          <Text size="xs" c="var(--app-text-muted)">
            {formatDateTime(v.at, i18n.language)}
          </Text>
        )}
      </Group>
      {!v ? (
        <Text c="var(--app-text-muted)">{t('studio.change.notValidated')}</Text>
      ) : v.issues.length === 0 ? (
        <Group gap="xs">
          <IconCircleCheck size={18} color="var(--mantine-color-green-text)" aria-hidden />
          <Text>{t('studio.change.valid')}</Text>
        </Group>
      ) : (
        <Stack gap="xs" component="ul" className={classes.fieldList}>
          {v.issues.map((i, n) => (
            <Group key={n} component="li" gap="sm" wrap="nowrap" align="flex-start">
              <Badge color={i.severity === 'error' ? 'red' : 'yellow'} size="sm" style={{ flexShrink: 0 }}>
                {t(`studio.change.severity.${i.severity}`)}
              </Badge>
              <Text size="sm">
                {i.item && (
                  <Text span fw={500}>
                    {i.item.code}
                    {i.path ? ` · ${i.path}` : ''}:{' '}
                  </Text>
                )}
                {i.message}
              </Text>
            </Group>
          ))}
        </Stack>
      )}
    </Card>
  );
}

/** Try a service before publishing: who would approve, which stages apply, and what follows, with no request created. */
export function TestRunCard({ change }: { change: ChangeRequest }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const services = change.items.filter((i) => i.kind === 'service');
  const [serviceVersionId, setService] = useState(services[0]!.versionId);
  const svc = services.find((s) => s.versionId === serviceVersionId) ?? services[0]!;
  const form = useQuery({
    queryKey: ['studio', 'form', svc.content.formVersionId],
    queryFn: () => api.get<FormVersion>(`/studio/forms/${svc.content.formVersionId}`),
    enabled: !!svc.content.formVersionId,
  });
  const [requesterId, setRequester] = useState<string | null>(null);
  const [values, setValues] = useState<FormValues>({});
  const [result, setResult] = useState<TestRunResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await api.post<TestRunResult>(`/studio/changes/${change.id}/test-run`, {
          serviceVersionId: svc.versionId,
          formData: values,
          requesterId: requesterId ?? undefined,
        }),
      );
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const labelOf = (key: string) => localized(form.data?.schema.fields.find((f) => f.key === key)?.label, i18n.language) || key;
  const after = Array.isArray(result?.afterApproval) ? (result.afterApproval as { key: string; title: { en: string; ar?: string } }[]) : [];
  return (
    <Card className={classes.panel} component="section" aria-labelledby="testrun-title">
      <Stack gap="md">
        <div>
          <Title order={2} size="h3" id="testrun-title">
            {t('studio.test.title')}
          </Title>
          <Text size="sm" c="var(--app-text-muted)">
            {t('studio.test.help')}
          </Text>
        </div>
        {services.length > 1 && (
          <Select
            label={t('studio.kind.service')}
            data={services.map((s) => ({ value: s.versionId, label: s.content.name }))}
            value={serviceVersionId}
            onChange={(v) => v && setService(v)}
            allowDeselect={false}
          />
        )}
        <UserPicker label={t('studio.test.requester')} description={t('studio.test.requesterHelp')} value={requesterId} onChange={setRequester} />
        {form.data && (
          <SmartForm
            form={normalizeForm(form.data.schema)}
            values={values}
            onChange={setValues}
            errors={Object.fromEntries((result?.formErrors ?? []).map((e) => [e.field, e.message]))}
          />
        )}
        <Button leftSection={<IconPlayerPlay size={18} className={classes.flipRtl} />} onClick={() => void run()} loading={busy} className={classes.inlineAdd}>
          {t('studio.test.run')}
        </Button>
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        {result && (
          <Stack gap="sm" aria-live="polite">
            {result.problems.map((p, i) => (
              <Alert key={i} color="red" icon={<IconAlertTriangle size={18} />}>
                {p}
              </Alert>
            ))}
            <Table.ScrollContainer minWidth={520}>
              <Table verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('studio.test.stage')}</Table.Th>
                    <Table.Th>{t('studio.test.applies')}</Table.Th>
                    <Table.Th>{t('studio.test.approvers')}</Table.Th>
                    <Table.Th>{t('studio.test.fills')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {result.stages.map((s) => (
                    <Table.Tr key={s.key}>
                      <Table.Td>{(i18n.language === 'ar' && s.nameAr) || s.name}</Table.Td>
                      <Table.Td>
                        <Badge color={s.applies ? 'green' : 'sand'} size="sm">
                          {s.applies ? t('studio.test.yes') : t('studio.test.skipped')}
                        </Badge>
                        {s.conditionError && (
                          <Text size="xs" c="red">
                            {s.conditionError}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>
                        {s.applies
                          ? s.approverNames.join(', ') || (
                              <Text c="red" size="sm">
                                {t('studio.test.nobody')}
                              </Text>
                            )
                          : '—'}
                        {s.applies && s.route !== undefined && (
                          <Text size="xs" c="dimmed">
                            {s.route === null ? t('studio.route.viaOtherwise') : t('studio.route.via', { n: s.route + 1 })}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>{s.editable.map(labelOf).join(', ') || '—'}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {after.length > 0 && (
              <Text size="sm">
                <Text span fw={500}>
                  {t('studio.test.after')}:{' '}
                </Text>
                {after.map((a) => localized(a.title, i18n.language)).join(', ')}
              </Text>
            )}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

export const BLANK_FORM = (t: (k: string) => string) => ({
  fields: [
    {
      key: 'details',
      type: 'textarea',
      label: { en: 'Details', ar: 'التفاصيل' },
      required: true,
      maxLength: 2000,
      help: { en: t('studio.add.blankHelpEn'), ar: t('studio.add.blankHelpAr') },
    },
  ],
});
export const BLANK_FLOW = {
  stages: [{ key: 'manager', name: 'Line manager', nameAr: 'المدير المباشر', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 480 }],
};

/** The guided page for one service in a change. */
export const designPath = (changeId: string, serviceVersionId: string) => `/studio/changes/${changeId}/design/${serviceVersionId}`;

/** A new service with a starter form (one "Details" field) and a one-stage manager approval, all drafts in the change. */
export async function createServiceDraft(
  api: ApiClient,
  changeId: string,
  s: { code: string; name: string; category: string; sysClassName: string },
  t: (k: string) => string,
): Promise<ChangeItem> {
  const withForm = await api.post<ChangeRequest>(`/studio/changes/${changeId}/forms`, { code: `${s.code}-form`, name: s.name, schema: BLANK_FORM(t) });
  const formVersionId = withForm.items.find((i) => i.kind === 'form' && i.code === `${s.code}-form`)!.versionId;
  const withFlow = await api.post<ChangeRequest>(`/studio/changes/${changeId}/workflows`, {
    code: `${s.code}-flow`,
    name: `${s.name} approval`,
    spec: BLANK_FLOW,
  });
  const approvalDefinitionVersionId = withFlow.items.find((i) => i.kind === 'approval' && i.code === `${s.code}-flow`)!.versionId;
  const next = await api.post<ChangeRequest>(`/studio/changes/${changeId}/services`, {
    code: s.code,
    sysClassName: s.sysClassName,
    name: s.name,
    category: s.category,
    formVersionId,
    approvalDefinitionVersionId,
    payload: { audience: [{ kind: 'everyone' }], active: true },
  });
  return next.items.find((i) => i.kind === 'service' && i.code === s.code)!;
}

/** Adds a new or existing definition to the change; a new service also gets a starter form and workflow. */
function AddItemModal({
  change,
  app,
  kind,
  onClose,
  onAdded,
}: {
  change: ChangeRequest;
  app?: StudioApp;
  kind: ItemKind | 'copy-form' | 'copy-approval';
  onClose: () => void;
  onAdded: (path?: string) => void;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [category, setCategory] = useState('');
  const [existing, setExisting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = kind === 'copy-form' || kind === 'copy-approval';
  const forms = useQuery({
    queryKey: ['studio', 'forms', change.appCode],
    queryFn: () => api.get<FormVersion[]>(`/studio/apps/${change.appCode}/forms`),
    enabled: kind === 'copy-form',
  });
  const services = useQuery({
    queryKey: ['studio', 'services', change.appCode],
    queryFn: () => api.get<ServiceSummary[]>(`/studio/apps/${change.appCode}/services`),
    enabled: kind === 'service',
  });
  // A new service needs a key no other service uses; changing an existing one starts from its own page.
  const taken = kind === 'service' && !!code && !!services.data?.some((x) => x.code === code);
  const flows = useQuery({
    queryKey: ['studio', 'workflows', change.appCode],
    queryFn: () => api.get<WorkflowVersion[]>(`/studio/apps/${change.appCode}/workflows`),
    enabled: kind === 'copy-approval',
  });
  const classesWithEditor = (app?.classes ?? []).filter((c) => typeSettingsEditor(c.sysClassName));
  const sysClassName = (classesWithEditor[0] ?? app?.classes[0])?.sysClassName ?? '';
  const latest = <T extends { code: string; status: string; versionNo: number }>(list: T[] = []) => [
    ...new Map(
      list
        .filter((v) => v.status === 'published')
        .sort((a, b) => a.versionNo - b.versionNo)
        .map((v) => [v.code, v]),
    ).values(),
  ];

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let next: ChangeRequest;
      if (kind === 'copy-form') {
        const f = forms.data!.find((x) => x.id === existing)!;
        next = await api.post<ChangeRequest>(`/studio/changes/${change.id}/forms`, { code: f.code, name: f.name, schema: f.schema });
      } else if (kind === 'copy-approval') {
        const w = flows.data!.find((x) => x.id === existing)!;
        next = await api.post<ChangeRequest>(`/studio/changes/${change.id}/workflows`, { code: w.code, name: w.name, spec: w.spec });
      } else if (kind === 'form') {
        next = await api.post<ChangeRequest>(`/studio/changes/${change.id}/forms`, { code, name, schema: BLANK_FORM(t) });
      } else if (kind === 'approval') {
        next = await api.post<ChangeRequest>(`/studio/changes/${change.id}/workflows`, { code, name, spec: BLANK_FLOW });
      } else {
        const svc = await createServiceDraft(api, change.id, { code, name, category, sysClassName }, t);
        onClose();
        return onAdded(designPath(change.id, svc.versionId));
      }
      const k = kind === 'copy-form' ? 'form' : kind === 'copy-approval' ? 'approval' : kind;
      const added = next.items.filter((i) => i.kind === k).at(-1)!;
      onClose();
      onAdded(`/studio/changes/${change.id}/${k}/${added.versionId}`);
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const title = copy
    ? t(kind === 'copy-form' ? 'studio.change.editForm' : 'studio.change.editWorkflow')
    : t('studio.add.title', { kind: t(`studio.kind.${kind}`) });
  return (
    <Modal opened onClose={onClose} title={title} centered>
      <Stack gap="md">
        {copy ? (
          <Select
            label={t(kind === 'copy-form' ? 'studio.kind.form' : 'studio.kind.approval')}
            data={(kind === 'copy-form' ? latest(forms.data) : latest(flows.data)).map((v) => ({ value: v.id, label: `${v.name} (v${v.versionNo})` }))}
            value={existing}
            onChange={setExisting}
            searchable
            required
          />
        ) : (
          <>
            <TextInput
              label={t('studio.add.name')}
              value={name}
              onChange={(e) => {
                setName(e.currentTarget.value);
                if (!codeTouched) setCode(slug(e.currentTarget.value));
              }}
              required
              data-autofocus
            />
            <TextInput
              label={t('studio.add.code')}
              description={t('studio.add.codeHelp')}
              value={code}
              onChange={(e) => {
                setCodeTouched(true);
                setCode(e.currentTarget.value);
              }}
              dir="ltr"
              classNames={{ input: classes.mono }}
              error={taken ? t('studio.add.serviceExists', { code }) : undefined}
              required
            />
            {kind === 'service' && (
              <TextInput label={t('studio.service.category')} value={category} onChange={(e) => setCategory(e.currentTarget.value)} required />
            )}
          </>
        )}
        {error && (
          <Text c="red" size="sm" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button
            onClick={() => void submit()}
            loading={busy}
            disabled={copy ? !existing : !name.trim() || !code || taken || (kind === 'service' && !category.trim())}
          >
            {t('studio.add.create')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
