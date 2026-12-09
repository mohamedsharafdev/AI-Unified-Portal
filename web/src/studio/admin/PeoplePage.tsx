import { Alert, Badge, Button, Card, Group, Loader, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconRefresh, IconSearch, IconUserPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { formatDate, formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { LinkList } from '../../components/LinkList';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import classes from '../Studio.module.css';
import { BackTo, usePeopleAdmin, useUnits } from './AdminShared';
import { type DirectoryCandidate, type DirectoryStatus, type Person, type ReviewDue, treeOrder, unitName } from './peopleApi';

/** Everyone who can use the portal: department, manager and status, mostly from the directory. */
export function PeoplePage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const { admin } = usePeopleAdmin();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'review' ? 'review' : 'people';
  const status = params.get('status') ?? 'active';
  const unit = params.get('unit') ?? '';
  const [text, setText] = useState(params.get('q') ?? '');
  const [q] = useDebouncedValue(text.trim(), 250);
  const [adding, setAdding] = useState(false);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const units = useUnits();
  const people = useQuery({
    queryKey: ['studio', 'people', q, unit, status],
    queryFn: () => api.get<Person[]>('/studio/people', { q: q || undefined, unit: unit || undefined, status }),
    enabled: view === 'people',
  });
  const due = useQuery({ queryKey: ['studio', 'people', 'review-queue'], queryFn: () => api.get<ReviewDue[]>('/studio/people/review-queue') });
  const lng = i18n.language;
  return (
    <>
      <PageHeader
        eyebrow={<BackTo to="/studio" label={t('studio.title')} />}
        title={t('studio.people.title')}
        subtitle={t('studio.people.subtitle')}
        actions={
          admin && (
            <Button leftSection={<IconUserPlus size={18} />} onClick={() => setAdding(true)}>
              {t('studio.people.add')}
            </Button>
          )
        }
      />
      <Stack gap="md">
        <DirectoryStrip admin={admin} />
        <SegmentedControl
          value={view}
          onChange={(v) => set('view', v === 'people' ? '' : v)}
          data={[
            { value: 'people', label: t('studio.people.everyone') },
            { value: 'review', label: t('studio.people.dueReview', { count: due.data?.length ?? 0 }) },
          ]}
          w="fit-content"
        />
        {view === 'people' ? (
          <Card className={classes.panel} padding={0}>
            <Group gap="sm" p="md" wrap="wrap" align="flex-end">
              <TextInput
                aria-label={t('studio.people.search')}
                placeholder={t('studio.people.searchPlaceholder')}
                leftSection={<IconSearch size={16} />}
                value={text}
                onChange={(e) => {
                  setText(e.currentTarget.value);
                  set('q', e.currentTarget.value.trim());
                }}
                style={{ flex: '1 1 14rem' }}
              />
              <Select
                aria-label={t('studio.people.department')}
                placeholder={t('studio.people.allDepartments')}
                data={treeOrder(units.data ?? []).map((u) => ({ value: u.id, label: `${'  '.repeat(u.depth)}${unitName(u, lng)}` }))}
                value={unit || null}
                onChange={(v) => set('unit', v ?? '')}
                clearable
                searchable
                style={{ flex: '1 1 12rem' }}
              />
              <SegmentedControl
                value={status}
                onChange={(v) => set('status', v === 'active' ? '' : v)}
                data={[
                  { value: 'active', label: t('studio.people.active') },
                  { value: 'disabled', label: t('studio.people.disabled') },
                  { value: 'all', label: t('studio.people.all') },
                ]}
              />
            </Group>
            <QueryState isLoading={people.isLoading} error={people.error} retry={() => void people.refetch()}>
              {people.data?.length === 0 ? (
                <EmptyState title={t('studio.people.empty')} hint={t('studio.people.emptyHint')} />
              ) : (
                <LinkList
                  label={t('studio.people.title')}
                  rows={(people.data ?? []).map((p) => ({
                    key: p.id,
                    href: `/studio/people/${p.id}`,
                    title: p.displayName,
                    meta: [
                      p.jobTitle,
                      unitName(p.orgUnitName ? { name: p.orgUnitName, nameAr: p.orgUnitNameAr } : undefined, lng),
                      p.managerName && t('studio.people.reportsTo', { name: p.managerName }),
                    ],
                    trail: (
                      <>
                        {!p.active && (
                          <Badge color="red" variant="light">
                            {t('studio.people.disabledBadge')}
                          </Badge>
                        )}
                        {(p.orgUnitSource === 'manual' || p.managerSource === 'manual') && (
                          <Badge color="yellow" variant="light">
                            {t('studio.people.source.manual')}
                          </Badge>
                        )}
                      </>
                    ),
                  }))}
                />
              )}
            </QueryState>
          </Card>
        ) : (
          <Card className={classes.panel} padding={0}>
            <Text size="sm" c="var(--app-text-muted)" p="md" pb={0}>
              {t('studio.people.reviewHint')}
            </Text>
            <QueryState isLoading={due.isLoading} error={due.error} retry={() => void due.refetch()}>
              {due.data?.length === 0 ? (
                <EmptyState title={t('studio.people.reviewEmpty')} />
              ) : (
                <LinkList
                  label={t('studio.people.dueReview', { count: due.data?.length ?? 0 })}
                  rows={(due.data ?? []).map((p) => ({
                    key: p.id,
                    href: `/studio/people/${p.id}#access`,
                    title: p.displayName,
                    meta: [
                      p.orgUnitName,
                      p.lastReviewedAt ? t('studio.people.lastReviewed', { date: formatDate(p.lastReviewedAt, lng) }) : t('studio.people.neverReviewed'),
                    ],
                    trail: <Badge variant="light">{t('studio.people.groupsCount', { count: p.groups })}</Badge>,
                  }))}
                />
              )}
            </QueryState>
          </Card>
        )}
      </Stack>
      {adding && <AddPersonModal onClose={() => setAdding(false)} />}
    </>
  );
}

/** Directory connection: when it last synced, what changed, and "Sync now". */
function DirectoryStrip({ admin }: { admin: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(false);
  const s = useQuery({ queryKey: ['studio', 'directory'], queryFn: () => api.get<DirectoryStatus>('/studio/directory') });
  const last = s.data?.runs[0];
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ counts: Record<string, number> }>('/studio/directory/sync', {});
      notify(t('studio.directory.synced', { updated: (r.counts.usersUpdated ?? 0) + (r.counts.usersCreated ?? 0), units: r.counts.units ?? 0 }), 'green');
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ['studio'] });
    }
  };
  if (!s.data) return null;
  return (
    <Card className={classes.panel} padding="md">
      <Group justify="space-between" gap="sm" wrap="wrap">
        <Stack gap={2} style={{ flex: '1 1 16rem' }}>
          <Group gap="xs">
            <Text fw={500}>{t('studio.directory.title')}</Text>
            {!s.data.connected ? (
              <Badge color="sand">{t('studio.directory.notConnected')}</Badge>
            ) : last?.status === 'failed' ? (
              <Badge color="red">{t('studio.directory.failed')}</Badge>
            ) : (
              <Badge color="green">{t('studio.directory.connected')}</Badge>
            )}
          </Group>
          <Text size="sm" c="var(--app-text-muted)">
            {!s.data.connected
              ? t('studio.directory.notConnectedHint')
              : last
                ? t('studio.directory.lastRun', { when: formatDateTime(last.startedAt, i18n.language) })
                : t('studio.directory.never')}
          </Text>
          {last?.status === 'failed' && last.error && (
            <Text size="sm" c="red">
              {last.error}
            </Text>
          )}
        </Stack>
        <Group gap="sm">
          {s.data.runs.length > 0 && (
            <Button variant="subtle" onClick={() => setHistory(true)}>
              {t('studio.directory.history')}
            </Button>
          )}
          {admin && s.data.connected && (
            <Button variant="default" leftSection={<IconRefresh size={18} />} onClick={() => void sync()} loading={busy}>
              {t('studio.directory.syncNow')}
            </Button>
          )}
        </Group>
      </Group>
      <Modal opened={history} onClose={() => setHistory(false)} title={t('studio.directory.history')} size="lg">
        <Stack gap="xs">
          {s.data.runs.map((r) => (
            <Card key={r.id} withBorder padding="sm">
              <Group justify="space-between" gap="xs">
                <Text size="sm" fw={500}>
                  {formatDateTime(r.startedAt, i18n.language)}
                </Text>
                <Badge color={r.status === 'failed' ? 'red' : r.status === 'running' ? 'blue' : 'green'} variant="light">
                  {t(`studio.directory.status.${r.status}`)}
                </Badge>
              </Group>
              <Text size="sm" c="var(--app-text-muted)">
                {t(`studio.directory.trigger.${r.trigger}`)}
                {r.startedByName ? ` · ${r.startedByName}` : ''}
              </Text>
              {r.status === 'succeeded' && (
                <Text size="sm">
                  {t('studio.directory.counts', {
                    created: r.counts.usersCreated ?? 0,
                    updated: r.counts.usersUpdated ?? 0,
                    disabled: r.counts.usersDisabled ?? 0,
                    units: r.counts.units ?? 0,
                    groups: r.counts.groups ?? 0,
                  })}
                </Text>
              )}
              {r.error && (
                <Text size="sm" c="red">
                  {r.error}
                </Text>
              )}
            </Card>
          ))}
        </Stack>
      </Modal>
    </Card>
  );
}

/** Find someone in the directory who is not in the portal yet and add them, with their department and manager. */
function AddPersonModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [q] = useDebouncedValue(text.trim(), 300);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const found = useQuery({
    queryKey: ['studio', 'candidates', q],
    queryFn: () => api.get<DirectoryCandidate[]>('/studio/people/candidates', { q }),
    retry: false,
  });
  const add = async (c: DirectoryCandidate) => {
    setBusy(c.externalId);
    setError(null);
    try {
      const r = await api.post<{ id: string }>('/studio/people', { externalId: c.externalId });
      notify(t('studio.people.added', { name: c.displayName }), 'green');
      await qc.invalidateQueries({ queryKey: ['studio'] });
      navigate(`/studio/people/${r.id}`);
    } catch (e) {
      setError(errorMessage(e, t));
      setBusy(null);
    }
  };
  return (
    <Modal opened onClose={onClose} title={t('studio.people.addTitle')} size="lg">
      <Stack gap="sm">
        <Text size="sm" c="var(--app-text-muted)">
          {t('studio.people.addHint')}
        </Text>
        <TextInput
          label={t('studio.people.searchDirectory')}
          placeholder={t('studio.people.searchPlaceholder')}
          leftSection={<IconSearch size={16} />}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          data-autofocus
        />
        {found.isLoading ? (
          <Group justify="center" py="md">
            <Loader size="sm" />
          </Group>
        ) : found.error ? (
          <Alert color="red" role="alert">
            {errorMessage(found.error, t)}
          </Alert>
        ) : found.data?.length === 0 ? (
          <EmptyState title={t('studio.people.noCandidates')} hint={t('studio.people.noCandidatesHint')} />
        ) : (
          <Stack gap="xs" role="list" aria-label={t('studio.people.searchDirectory')}>
            {found.data?.map((c) => (
              <Card key={c.externalId} withBorder padding="sm" role="listitem">
                <Group justify="space-between" gap="sm" wrap="nowrap">
                  <Stack gap={0} miw={0}>
                    <Text fw={500} lineClamp={1}>
                      <bdi>{c.displayName}</bdi>
                    </Text>
                    <Text size="sm" c="var(--app-text-muted)" lineClamp={1}>
                      {[c.jobTitle, c.department].filter(Boolean).join(' · ') || c.email}
                    </Text>
                  </Stack>
                  <Button
                    size="compact-sm"
                    onClick={() => void add(c)}
                    loading={busy === c.externalId}
                    disabled={!!busy}
                    aria-label={t('studio.people.addNamed', { name: c.displayName })}
                  >
                    {t('studio.people.addOne')}
                  </Button>
                </Group>
              </Card>
            ))}
          </Stack>
        )}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
      </Stack>
    </Modal>
  );
}
