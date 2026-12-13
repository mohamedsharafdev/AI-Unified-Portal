import { Alert, Badge, Button, Card, Group, Modal, Select, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconChevronRight, IconClockHour4, IconCopy, IconPencil, IconPlus, IconRoute, IconWorld } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatNumber } from '../app/format';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { can, type ChangeRequest, type Scenario, type StudioApp } from './api';
import { BLANK_FLOW } from './ChangePage';
import { SlaPoliciesTab, useSlaPolicies, useStageDeadline } from './SlaLibrary';
import { useStudioMe } from './StudioHome';
import classes from './Studio.module.css';

const approvalPath = (changeId: string, versionId: string) => `/studio/changes/${changeId}/approval/${versionId}`;

/** A code from a name: lower case, words joined by dashes, unique enough with a short suffix. */
function codeOf(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${/^[a-z]/.test(base) ? base : `scenario-${base}`}-${Date.now().toString(36).slice(-4)}`.replace(/-+/g, '-');
}

type LibraryTab = 'scenarios' | 'deadlines';

/**
 * The shared library: what is defined once and picked by name everywhere. Approval scenarios
 * and named deadlines live here; notification templates have their own page, linked as a tab.
 */
export function ScenariosPage() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab: LibraryTab = params.get('tab') === 'deadlines' ? 'deadlines' : 'scenarios';
  const me = useStudioMe();
  const admin = can(me.data, 'admin');
  const { api } = useSession();
  const scenarios = useQuery({ queryKey: ['studio', 'scenarios'], queryFn: () => api.get<Scenario[]>('/studio/scenarios') });
  const policies = useSlaPolicies();
  const [newDeadline, setNewDeadline] = useState(false);
  const [newScenario, setNewScenario] = useState(false);
  const n = (x: number | undefined) => (x === undefined ? '…' : formatNumber(x, i18n.language));
  const tabs = [
    { key: 'scenarios', icon: IconRoute, count: scenarios.data?.length },
    { key: 'deadlines', icon: IconClockHour4, count: policies.data?.length },
  ] as const;
  return (
    <>
      <PageHeader
        back={{ to: '/studio', label: t('studio.title') }}
        title={t('studio.library.title')}
        subtitle={t('studio.library.subtitle')}
        actions={
          tab === 'deadlines'
            ? admin && (
                <Button leftSection={<IconPlus size={18} />} onClick={() => setNewDeadline(true)}>
                  {t('studio.sla.new')}
                </Button>
              )
            : (admin || me.data?.grants.some((g) => g.role === 'designer')) && (
                <Button leftSection={<IconPlus size={18} />} onClick={() => setNewScenario(true)}>
                  {t('studio.scenarios.new')}
                </Button>
              )
        }
      />
      <nav className={classes.libraryTabs} aria-label={t('studio.library.title')}>
        {tabs.map((x) => (
          <UnstyledButton
            key={x.key}
            className={classes.libraryTab}
            data-on={tab === x.key || undefined}
            aria-current={tab === x.key ? 'page' : undefined}
            onClick={() => setParams(x.key === 'scenarios' ? {} : { tab: x.key }, { replace: true })}
          >
            <x.icon size={16} aria-hidden />
            {t(`studio.library.${x.key}`)}
            <span className={classes.libraryCount}>{n(x.count)}</span>
          </UnstyledButton>
        ))}
        {admin && (
          <Link to="/studio/notifications" className={classes.libraryTab}>
            {t('studio.library.notifications')}
            <IconChevronRight size={14} className={classes.flipRtl} aria-hidden />
          </Link>
        )}
      </nav>
      {tab === 'deadlines' ? (
        <SlaPoliciesTab admin={admin} creating={newDeadline} onCreated={() => setNewDeadline(false)} />
      ) : (
        <ScenarioList creating={newScenario} onCreated={() => setNewScenario(false)} />
      )}
    </>
  );
}

/**
 * Approval scenarios: named approvals (stages, approvers, stage SLAs) that services link to.
 * Shared ones serve every module. Each shows where it is used and moves services on an
 * older version to the latest one through a change request, so nothing changes unreviewed.
 */
function ScenarioList({ creating: creatingNew, onCreated }: { creating: boolean; onCreated: () => void }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const deadline = useStageDeadline();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useStudioMe();
  const admin = can(me.data, 'admin');
  const list = useQuery({ queryKey: ['studio', 'scenarios'], queryFn: () => api.get<Scenario[]>('/studio/scenarios') });
  const apps = useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps') });
  const designable = (apps.data ?? []).filter((a) => can(me.data, 'designer', a.code));
  const appName = (code: string | null) => {
    const a = apps.data?.find((x) => x.code === code);
    return a ? (i18n.language === 'ar' && a.nameAr) || a.name : (code ?? '');
  };
  const [creatingFrom, setCreating] = useState<{ from?: Scenario } | null>(null);
  const creating = creatingNew ? {} : creatingFrom;
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, f: () => Promise<void>) => {
    setBusy(key);
    try {
      await f();
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(null);
    }
  };

  /** Opens a change with a new draft of the scenario (its own app, or the first app you design for a shared one). */
  const edit = (s: Scenario) =>
    run(`edit-${s.code}`, async () => {
      if (s.draft?.changeId) return void navigate(approvalPath(s.draft.changeId, s.draft.versionId));
      const app = s.appCode ?? designable[0]?.code;
      if (!app || !s.published) return;
      const flow = await api.get<{ spec: unknown }>(`/studio/workflows/${s.published.versionId}`);
      const c = await api.post<ChangeRequest>(`/studio/apps/${app}/changes`, { title: t('studio.scenarios.editTitle', { name: s.name }) });
      const next = await api.post<ChangeRequest>(`/studio/changes/${c.id}/workflows`, { code: s.code, name: s.name, spec: flow.spec });
      const item = next.items.filter((i) => i.kind === 'approval' && i.code === s.code).at(-1)!;
      await qc.invalidateQueries({ queryKey: ['studio'] });
      navigate(approvalPath(c.id, item.versionId));
    });

  const update = (s: Scenario, app: string) =>
    run(`update-${s.code}-${app}`, async () => {
      const r = await api.post<{ change: ChangeRequest; skipped: { code: string }[] }>(
        `/studio/apps/${app}/scenarios/${encodeURIComponent(s.code)}/update-services`,
      );
      notify(t('studio.scenarios.updated'));
      if (r.skipped.length) notify(t('studio.scenarios.skipped', { list: r.skipped.map((x) => x.code).join(', ') }), 'yellow');
      await qc.invalidateQueries({ queryKey: ['studio'] });
      navigate(`/studio/changes/${r.change.id}`);
    });

  return (
    <>
      <QueryState isLoading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
        {list.data?.length === 0 ? (
          <EmptyState title={t('studio.scenarios.empty')} hint={t('studio.scenarios.emptyHint')} />
        ) : (
          <Stack gap="md">
            {list.data?.map((s) => {
              const outdated = [...new Set(s.usedBy.filter((u) => !u.latest).map((u) => u.appCode))];
              return (
                <Card key={s.code} className={classes.panel} component="section" aria-label={s.name}>
                  <Stack gap="md">
                    <Group justify="space-between" align="flex-start" gap="sm">
                      <Group gap="sm" wrap="nowrap" miw={0} align="flex-start">
                        <span className={classes.appIcon} aria-hidden>
                          <IconRoute size={22} stroke={1.7} />
                        </span>
                        <Stack gap={4} miw={0}>
                          <Title order={2} size="h4">
                            <bdi>{s.name}</bdi>
                          </Title>
                          <Group gap={6}>
                            {s.shared ? (
                              <Badge color="brand" leftSection={<IconWorld size={13} aria-hidden />}>
                                {t('studio.scenarios.shared')}
                              </Badge>
                            ) : (
                              <Badge color="sand">{appName(s.appCode)}</Badge>
                            )}
                            {s.published ? (
                              <Badge color="sand" variant="outline">
                                v{s.published.versionNo} · {t('studio.scenarios.stages', { count: s.published.stages.length })}
                              </Badge>
                            ) : (
                              <Badge color="yellow">{t('studio.scenarios.noStages')}</Badge>
                            )}
                            {s.draft && !s.draft.changeId && <Badge color="yellow">{t('studio.scenarios.draftElsewhere', { n: s.draft.versionNo })}</Badge>}
                          </Group>
                        </Stack>
                      </Group>
                      <Group gap="xs">
                        {s.published && (admin || designable.length > 0) && (
                          <Button variant="default" leftSection={<IconCopy size={16} />} onClick={() => setCreating({ from: s })}>
                            {t('studio.scenarios.duplicate')}
                          </Button>
                        )}
                        {s.canEdit && (s.published || s.draft?.changeId) && (
                          <Button variant="default" leftSection={<IconPencil size={16} />} loading={busy === `edit-${s.code}`} onClick={() => void edit(s)}>
                            {s.draft?.changeId ? t('studio.scenarios.openDraft', { n: s.draft.versionNo }) : t('studio.scenarios.edit')}
                          </Button>
                        )}
                      </Group>
                    </Group>

                    {s.published && (
                      <ol className={classes.scenarioStages} aria-label={t('studio.scenarios.stages', { count: s.published.stages.length })}>
                        {s.published.stages.map((st, i) => (
                          <Fragment key={i}>
                            <li className={classes.scenarioStage}>
                              <span className={classes.scenarioStep} aria-hidden>
                                {i + 1}
                              </span>
                              <bdi>{(i18n.language === 'ar' && st.nameAr) || st.name}</bdi>
                              {deadline(st) && (
                                <Text span size="xs" c="var(--app-text-muted)">
                                  <IconClockHour4 size={12} aria-hidden /> {deadline(st)}
                                </Text>
                              )}
                            </li>
                            {i < s.published!.stages.length - 1 && (
                              <IconChevronRight size={16} className={`${classes.flipRtl} ${classes.scenarioArrow}`} aria-hidden />
                            )}
                          </Fragment>
                        ))}
                      </ol>
                    )}

                    <Stack gap={6}>
                      <Text size="sm" fw={600}>
                        {s.usedBy.length ? t('studio.scenarios.usedBy', { count: s.usedBy.length }) : t('studio.scenarios.unused')}
                      </Text>
                      {s.usedBy.length > 0 && (
                        <ul className={classes.scenarioUses}>
                          {s.usedBy.map((u) => (
                            <li key={u.code}>
                              <Link to={`/studio/apps/${u.appCode}/services/${u.code}`}>
                                <bdi>{(i18n.language === 'ar' && u.nameAr) || u.name}</bdi>
                              </Link>
                              <Text span size="xs" c="var(--app-text-muted)">
                                {appName(u.appCode)}
                              </Text>
                              {u.latest ? (
                                <Badge size="sm" color="sand" variant="outline">
                                  {t('studio.scenarios.latest')}
                                </Badge>
                              ) : (
                                <Badge size="sm" color="yellow">
                                  {t('studio.scenarios.older', { n: u.versionNo })}
                                </Badge>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </Stack>

                    {s.published &&
                      outdated.map((app) => {
                        const n = s.usedBy.filter((u) => u.appCode === app && !u.latest).length;
                        return (
                          <Alert key={app} color="yellow" icon={<IconAlertTriangle size={18} />}>
                            <Group justify="space-between" gap="sm">
                              <Text size="sm">{t('studio.scenarios.outdated', { count: n, app: appName(app) })}</Text>
                              {can(me.data, 'designer', app) && (
                                <Button size="compact-sm" loading={busy === `update-${s.code}-${app}`} onClick={() => void update(s, app)}>
                                  {t('studio.scenarios.update', { n: s.published!.versionNo })}
                                </Button>
                              )}
                            </Group>
                          </Alert>
                        );
                      })}
                  </Stack>
                </Card>
              );
            })}
          </Stack>
        )}
      </QueryState>
      <NewScenario
        key={creating?.from?.code ?? 'new'}
        opened={!!creating}
        from={creating?.from}
        onClose={() => {
          setCreating(null);
          onCreated();
        }}
        admin={admin}
        apps={designable.map((a) => ({ value: a.code, label: (i18n.language === 'ar' && a.nameAr) || a.name }))}
      />
    </>
  );
}

/**
 * Name the scenario and say who may use it; then its stages are designed in the workflow
 * designer. With `from`, it starts as a copy of that scenario's stages (a duplicate to adjust).
 */
function NewScenario({
  opened,
  onClose,
  admin,
  apps,
  from,
}: {
  opened: boolean;
  onClose: () => void;
  admin: boolean;
  apps: { value: string; label: string }[];
  from?: Scenario;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(from ? t('studio.scenarios.copyName', { name: from.name }) : '');
  const [owner, setOwner] = useState<string | null>(admin ? 'shared' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = [...(admin ? [{ value: 'shared', label: t('studio.scenarios.sharedOption') }] : []), ...apps];
  const shared = (owner ?? options[0]?.value) === 'shared';
  const app = shared ? apps[0]?.value : (owner ?? options[0]?.value);

  const create = async () => {
    if (!name.trim() || !app) return;
    setBusy(true);
    setError(null);
    try {
      const code = codeOf(name);
      const spec = from?.published ? (await api.get<{ spec: unknown }>(`/studio/workflows/${from.published.versionId}`)).spec : BLANK_FLOW;
      const c = await api.post<ChangeRequest>(`/studio/apps/${app}/changes`, { title: t('studio.scenarios.changeTitle', { name: name.trim() }) });
      const next = await api.post<ChangeRequest>(`/studio/changes/${c.id}/workflows`, {
        code,
        name: name.trim(),
        spec,
        ...(shared ? { shared: true } : {}),
      });
      const item = next.items.find((i) => i.kind === 'approval' && i.code === code)!;
      await qc.invalidateQueries({ queryKey: ['studio'] });
      navigate(approvalPath(c.id, item.versionId));
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={from ? t('studio.scenarios.duplicateTitle', { name: from.name }) : t('studio.scenarios.newTitle')} centered>
      <Stack gap="md">
        {from?.published && (
          <Text size="sm" c="var(--app-text-muted)">
            {t('studio.scenarios.duplicateHint', { stages: from.published.stages.map((s) => s.name).join(' → ') })}
          </Text>
        )}
        <TextInput
          label={t('studio.scenarios.name')}
          placeholder={t('studio.scenarios.namePlaceholder')}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          required
          data-autofocus
        />
        <Select
          label={t('studio.scenarios.owner')}
          description={admin ? t('studio.scenarios.ownerHelp') : undefined}
          data={options}
          value={owner ?? options[0]?.value ?? null}
          onChange={setOwner}
          allowDeselect={false}
        />
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void create()} loading={busy} disabled={!name.trim() || !app}>
            {t('studio.scenarios.create')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
