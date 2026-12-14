import { Alert, Anchor, Badge, Button, Card, Group, Modal, SegmentedControl, Select, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconCheck, IconUserOff } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { formatDate, formatDateTime } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { UserPicker } from '../../features/service/UserPicker';
import classes from '../Studio.module.css';
import { ActivityPanel } from './InsightsPages';
import { Muted, SourceBadge, usePeopleAdmin, useUnits } from './AdminShared';
import { type PersonDetail, treeOrder, unitName } from './peopleApi';
import { PersonMatrices } from './PersonMatrices';

/** One person: department and manager (from the directory or corrected here), access, reviews, and switching access off. */
export function PersonPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { api } = useSession();
  const { admin } = usePeopleAdmin();
  const q = useQuery({ queryKey: ['studio', 'person', id], queryFn: () => api.get<PersonDetail>(`/studio/people/${id}`) });
  const p = q.data;
  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
      {p && (
        <>
          <PageHeader
            back={{ to: '/studio/people', label: t('studio.people.title') }}
            title={
              <Group gap="sm" component="span">
                <bdi>{p.displayName}</bdi>
                {!p.active && (
                  <Badge color="red" variant="light" size="lg">
                    {t('studio.people.disabledBadge')}
                  </Badge>
                )}
              </Group>
            }
            subtitle={[p.jobTitle, p.email, p.employeeId].filter(Boolean).join(' · ')}
          />
          <div className={classes.adminGrid}>
            <Stack gap="md">
              <Placement person={p} admin={admin} />
              <Account person={p} admin={admin} />
            </Stack>
            <Stack gap="md">
              <PersonMatrices userId={p.id} />
              <Access person={p} admin={admin} />
              <ActivityPanel userId={p.id} />
            </Stack>
          </div>
        </>
      )}
    </QueryState>
  );
}

function Placement({ person: p, admin }: { person: PersonDetail; admin: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const units = useUnits();
  const [unitId, setUnitId] = useState<string | null>(p.orgUnitId);
  const [managerId, setManagerId] = useState<string | null>(p.managerId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = unitId !== p.orgUnitId || managerId !== p.managerId;
  const manual = p.orgUnitSource === 'manual' || p.managerSource === 'manual';
  const save = async (body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<PersonDetail>(`/studio/people/${p.id}/placement`, body);
      setUnitId(next.orgUnitId);
      setManagerId(next.managerId);
      notify(t('studio.people.placementSaved'), 'green');
      await qc.invalidateQueries({ queryKey: ['studio'] });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const lng = i18n.language;
  return (
    <Card className={classes.panel}>
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t('studio.people.placement')}
        </Title>
        <Muted>{t('studio.people.placementHint')}</Muted>
        <Select
          label={
            <Group gap="xs" component="span">
              {t('studio.people.department')}
              <SourceBadge source={p.orgUnitSource} />
            </Group>
          }
          data={treeOrder(units.data ?? []).map((u) => ({ value: u.id, label: `${'— '.repeat(u.depth)}${unitName(u, lng)}` }))}
          value={unitId}
          onChange={setUnitId}
          searchable
          clearable
          disabled={!admin}
          placeholder={t('studio.people.noDepartment')}
        />
        <UserPicker
          label={
            <Group gap="xs" component="span">
              {t('studio.people.manager')}
              <SourceBadge source={p.managerSource} />
            </Group>
          }
          value={managerId}
          onChange={setManagerId}
          exclude={[p.id]}
          disabled={!admin}
        />
        <Card withBorder padding="sm" bg="var(--app-canvas)">
          <Text size="sm" fw={500}>
            {t('studio.people.departmentHead')}
          </Text>
          <Muted>{p.departmentHead ? t('studio.people.departmentHeadIs', { name: p.departmentHead.name }) : t('studio.people.noDepartmentHead')}</Muted>
        </Card>
        {p.reports.length > 0 && (
          <Muted>
            {t('studio.people.reports', { count: p.reports.length })}:{' '}
            {p.reports.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ' · '}
                <Anchor component={Link} to={`/studio/people/${r.id}`} size="sm">
                  {r.name}
                </Anchor>
              </span>
            ))}
          </Muted>
        )}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        {admin && (
          <Group gap="sm" justify="flex-end">
            {manual && (
              <Button variant="subtle" onClick={() => void save({ useDirectory: ['department', 'manager'] })} disabled={busy}>
                {t('studio.people.useDirectory')}
              </Button>
            )}
            <Button
              onClick={() =>
                void save({
                  ...(unitId !== p.orgUnitId ? { orgUnitId: unitId } : {}),
                  ...(managerId !== p.managerId ? { managerId } : {}),
                })
              }
              disabled={!changed}
              loading={busy}
            >
              {t('studio.people.savePlacement')}
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}

function Account({ person: p, admin }: { person: PersonDetail; admin: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['studio'] });
  const disable = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/studio/people/${p.id}/disable`, { reason: reason.trim() });
      notify(t('studio.people.disabledDone', { name: p.displayName }), 'green');
      setOpen(false);
      await refresh();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className={classes.panel}>
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t('studio.people.account')}
        </Title>
        {p.active ? (
          <Muted>{t('studio.people.activeHint')}</Muted>
        ) : (
          <Alert color="red" variant="light" title={t('studio.people.disabledSince', { date: formatDate(p.disabledAt, i18n.language) })}>
            {p.disabledReason}
          </Alert>
        )}
        {admin && (
          <Group justify="flex-end">
            {p.active ? (
              <Button variant="subtle" color="red" leftSection={<IconUserOff size={18} />} onClick={() => setOpen(true)}>
                {t('studio.people.disable')}
              </Button>
            ) : (
              <ConfirmAction
                label={t('studio.people.enable')}
                title={t('studio.people.enableTitle')}
                message={t('studio.people.enableMessage', { name: p.displayName })}
                confirmLabel={t('studio.people.enable')}
                cancelLabel={t('app.cancel')}
                color="brand"
                icon={<IconCheck size={18} />}
                onConfirm={async () => {
                  await api.post(`/studio/people/${p.id}/enable`, {});
                  notify(t('studio.people.enabledDone', { name: p.displayName }), 'green');
                  await refresh();
                }}
              />
            )}
          </Group>
        )}
      </Stack>
      <Modal opened={open} onClose={() => setOpen(false)} title={t('studio.people.disableTitle', { name: p.displayName })}>
        <Stack gap="sm">
          <Text size="sm">{t('studio.people.disableMessage')}</Text>
          <Textarea
            label={t('studio.people.reason')}
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            maxLength={500}
            required
            autosize
            minRows={2}
          />
          {error && (
            <Alert color="red" role="alert">
              {error}
            </Alert>
          )}
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={() => setOpen(false)}>
              {t('app.cancel')}
            </Button>
            <Button color="red" onClick={() => void disable()} loading={busy} disabled={!reason.trim()}>
              {t('studio.people.disable')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}

function Access({ person: p, admin }: { person: PersonDetail; admin: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [reviewing, setReviewing] = useState(false);
  const [decision, setDecision] = useState<'keep' | 'changed'>('keep');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/studio/people/${p.id}/reviews`, { decision, note: note.trim() });
      notify(t('studio.people.reviewed'), 'green');
      setReviewing(false);
      setNote('');
      await qc.invalidateQueries({ queryKey: ['studio'] });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const lng = i18n.language;
  return (
    <Card className={classes.panel} id="access">
      <Stack gap="sm">
        <Group justify="space-between" gap="sm">
          <Title order={2} size="h4">
            {t('studio.people.access')}
          </Title>
          {admin && p.active && (
            <Button size="compact-sm" variant="light" onClick={() => setReviewing(true)}>
              {t('studio.people.recordReview')}
            </Button>
          )}
        </Group>
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('studio.people.groups')}
          </Text>
          {p.groups.length === 0 ? (
            <Muted>{t('studio.people.noGroups')}</Muted>
          ) : (
            <Group gap={6}>
              {p.groups.map((g) => (
                <Badge
                  key={g.id}
                  component={Link}
                  to={`/studio/groups/${g.id}`}
                  variant="light"
                  color={g.fromDirectory ? 'sand' : 'blue'}
                  style={{ cursor: 'pointer' }}
                >
                  {g.name}
                </Badge>
              ))}
            </Group>
          )}
        </div>
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('studio.people.roles')}
          </Text>
          {p.roles.length === 0 ? (
            <Muted>{t('studio.people.noRoles')}</Muted>
          ) : (
            <Stack gap={4}>
              {p.roles.map((r) => (
                <Text key={r.grantId} size="sm">
                  <Text span ff="monospace" size="sm">
                    {r.role}
                  </Text>{' '}
                  <Text span size="sm" c="var(--app-text-muted)">
                    {r.viaGroup ? t('studio.people.viaGroup', { name: r.viaGroup.name }) : t('studio.people.direct')}
                  </Text>
                </Text>
              ))}
            </Stack>
          )}
        </div>
        {p.studioRoles.length > 0 && (
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t('studio.people.studioRoles')}
            </Text>
            <Stack gap={4}>
              {p.studioRoles.map((r, i) => (
                <Text key={i} size="sm">
                  {t(`studio.role.${r.role}`)} · {r.appCode ?? t('studio.roles.allApps')} ·{' '}
                  <Text span size="sm" c="var(--app-text-muted)">
                    {t('studio.people.until', { date: formatDate(r.validUntil, lng) })}
                  </Text>
                </Text>
              ))}
            </Stack>
          </div>
        )}
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('studio.people.reviews')}
          </Text>
          {p.reviews.length === 0 ? (
            <Muted>{t('studio.people.neverReviewed')}</Muted>
          ) : (
            <Stack gap={6}>
              {p.reviews.map((r) => (
                <div key={r.id}>
                  <Text size="sm">
                    <Badge size="sm" variant="light" color={r.decision === 'keep' ? 'green' : 'yellow'} me={6}>
                      {t(`studio.people.decision.${r.decision}`)}
                    </Badge>
                    {t('studio.people.reviewedBy', { name: r.reviewerName, when: formatDateTime(r.reviewedAt, lng) })}
                  </Text>
                  {r.note && <Muted>{r.note}</Muted>}
                </div>
              ))}
            </Stack>
          )}
        </div>
      </Stack>
      <Modal opened={reviewing} onClose={() => setReviewing(false)} title={t('studio.people.recordReview')}>
        <Stack gap="sm">
          <Text size="sm">{t('studio.people.reviewQuestion', { name: p.displayName })}</Text>
          <SegmentedControl
            value={decision}
            onChange={(v) => setDecision(v as 'keep' | 'changed')}
            data={[
              { value: 'keep', label: t('studio.people.decision.keep') },
              { value: 'changed', label: t('studio.people.decision.changed') },
            ]}
            fullWidth
          />
          <Textarea label={t('studio.people.note')} value={note} onChange={(e) => setNote(e.currentTarget.value)} maxLength={1000} autosize minRows={2} />
          {error && (
            <Alert color="red" role="alert">
              {error}
            </Alert>
          )}
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={() => setReviewing(false)}>
              {t('app.cancel')}
            </Button>
            <Button onClick={() => void review()} loading={busy}>
              {t('studio.people.saveReview')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}
