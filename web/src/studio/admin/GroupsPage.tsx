import { ActionIcon, Alert, Autocomplete, Badge, Button, Card, Group, Modal, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { ConfirmAction } from '../../components/ConfirmAction';
import { EmptyState } from '../../components/EmptyState';
import { LinkList } from '../../components/LinkList';
import { PageHeader } from '../../components/PageHeader';
import { errorMessage, QueryState } from '../../components/QueryState';
import { UserPicker } from '../../features/service/UserPicker';
import classes from '../Studio.module.css';
import { BackTo, Muted, usePeopleAdmin } from './AdminShared';
import type { GroupMember, PortalGroup, RunRoleGrant } from './peopleApi';

function useGroups() {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'groups'], queryFn: () => api.get<PortalGroup[]>('/studio/groups') });
}

/** Groups from the directory (read-only members) and groups made in the portal; roles are granted to groups. */
export function GroupsPage() {
  const { t } = useTranslation();
  const { admin } = usePeopleAdmin();
  const groups = useGroups();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        eyebrow={<BackTo to="/studio" label={t('studio.title')} />}
        title={t('studio.groups.title')}
        subtitle={t('studio.groups.subtitle')}
        actions={
          admin && (
            <Button leftSection={<IconPlus size={18} />} onClick={() => setCreating(true)}>
              {t('studio.groups.new')}
            </Button>
          )
        }
      />
      <Card className={classes.panel} padding={0}>
        <QueryState isLoading={groups.isLoading} error={groups.error} retry={() => void groups.refetch()}>
          {groups.data?.length === 0 ? (
            <EmptyState title={t('studio.groups.empty')} />
          ) : (
            <LinkList
              label={t('studio.groups.title')}
              rows={(groups.data ?? []).map((g) => ({
                key: g.id,
                href: `/studio/groups/${g.id}`,
                title: g.name,
                meta: [t('studio.groups.members', { count: g.members }), g.roles.length ? g.roles.join(', ') : null],
                trail: (
                  <>
                    {!g.active && (
                      <Badge color="red" variant="light">
                        {t('studio.groups.inactive')}
                      </Badge>
                    )}
                    <Badge color={g.fromDirectory ? 'sand' : 'blue'} variant="light">
                      {g.fromDirectory ? t('studio.people.source.directory') : t('studio.groups.portal')}
                    </Badge>
                  </>
                ),
              }))}
            />
          )}
        </QueryState>
      </Card>
      {creating && <NewGroupModal onClose={() => setCreating(false)} />}
    </>
  );
}

function NewGroupModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const g = await api.post<{ id: string }>('/studio/groups', { name: name.trim() });
      await qc.invalidateQueries({ queryKey: ['studio'] });
      notify(t('studio.groups.created'), 'green');
      navigate(`/studio/groups/${g.id}`);
    } catch (e) {
      setError(errorMessage(e, t));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={t('studio.groups.new')}>
      <Stack gap="sm">
        <Muted>{t('studio.groups.newHint')}</Muted>
        <TextInput label={t('studio.groups.name')} value={name} onChange={(e) => setName(e.currentTarget.value)} required data-autofocus />
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void create()} loading={busy} disabled={!name.trim()}>
            {t('studio.groups.create')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** One group: its members and the run-time roles it carries. */
export function GroupPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { api } = useSession();
  const qc = useQueryClient();
  const { admin } = usePeopleAdmin();
  const groups = useGroups();
  const g = groups.data?.find((x) => x.id === id);
  const members = useQuery({ queryKey: ['studio', 'groups', id, 'members'], queryFn: () => api.get<GroupMember[]>(`/studio/groups/${id}/members`) });
  const grants = useQuery({ queryKey: ['studio', 'run-roles'], queryFn: () => api.get<RunRoleGrant[]>('/studio/run-roles') });
  const [adding, setAdding] = useState<string | null>(null);
  const [role, setRole] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const editable = admin && !!g && !g.fromDirectory;
  const refresh = () => qc.invalidateQueries({ queryKey: ['studio'] });
  const run = async (fn: () => Promise<unknown>, done: string, key = 'other') => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      notify(done, 'green');
      await refresh();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(null);
    }
  };
  const mine = (grants.data ?? []).filter((r) => r.groupId === id);
  const knownRoles = [...new Set((grants.data ?? []).map((r) => r.role))].sort();
  return (
    <QueryState isLoading={groups.isLoading} error={groups.error} retry={() => void groups.refetch()}>
      {!g ? (
        <EmptyState title={t('studio.groups.notFound')} />
      ) : (
        <>
          <PageHeader
            eyebrow={<BackTo to="/studio/groups" label={t('studio.groups.title')} />}
            title={g.name}
            subtitle={g.fromDirectory ? t('studio.groups.fromDirectoryHint') : t('studio.groups.portalHint')}
            actions={
              editable && (
                <Switch
                  label={t('studio.groups.activeLabel')}
                  checked={g.active}
                  onChange={(e) => {
                    const active = e.currentTarget.checked;
                    void run(() => api.put(`/studio/groups/${g.id}`, { active }), t('studio.groups.saved'));
                  }}
                />
              )
            }
          />
          {error && (
            <Alert color="red" role="alert" mb="md">
              {error}
            </Alert>
          )}
          <div className={classes.adminGrid}>
            <Card className={classes.panel}>
              <Stack gap="sm">
                <Title order={2} size="h4">
                  {t('studio.groups.membersTitle', { count: members.data?.length ?? 0 })}
                </Title>
                {editable && (
                  <Group gap="sm" align="flex-end" wrap="wrap">
                    <div style={{ flex: '1 1 14rem' }}>
                      <UserPicker label={t('studio.groups.addMember')} value={adding} onChange={setAdding} exclude={(members.data ?? []).map((m) => m.id)} />
                    </div>
                    <Button
                      size="md"
                      disabled={!adding}
                      loading={busy === 'member'}
                      onClick={() =>
                        void run(
                          async () => {
                            await api.post(`/studio/groups/${g.id}/members`, { userId: adding });
                            setAdding(null);
                          },
                          t('studio.groups.memberAdded'),
                          'member',
                        )
                      }
                    >
                      {t('studio.groups.add')}
                    </Button>
                  </Group>
                )}
                <QueryState isLoading={members.isLoading} error={members.error} retry={() => void members.refetch()}>
                  {members.data?.length === 0 ? (
                    <Muted>{t('studio.groups.noMembers')}</Muted>
                  ) : (
                    <ul className={classes.plainList} aria-label={t('studio.groups.membersTitle', { count: members.data?.length ?? 0 })}>
                      {members.data?.map((m) => (
                        <li key={m.id}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <Text size="sm" fw={500} lineClamp={1}>
                              <bdi>{m.displayName}</bdi>
                              {!m.active && (
                                <Badge size="xs" color="red" variant="light" ms={6}>
                                  {t('studio.people.disabledBadge')}
                                </Badge>
                              )}
                            </Text>
                            <Text size="xs" c="var(--app-text-muted)" lineClamp={1}>
                              {m.email}
                            </Text>
                          </div>
                          {editable && (
                            <ActionIcon
                              variant="subtle"
                              color="red"
                              size="lg"
                              aria-label={t('studio.groups.removeMember', { name: m.displayName })}
                              onClick={() => void run(() => api.delete(`/studio/groups/${g.id}/members/${m.id}`), t('studio.groups.memberRemoved'))}
                            >
                              <IconTrash size={18} />
                            </ActionIcon>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </QueryState>
              </Stack>
            </Card>
            <Card className={classes.panel}>
              <Stack gap="sm">
                <Title order={2} size="h4">
                  {t('studio.groups.roles')}
                </Title>
                <Muted>{t('studio.groups.rolesHint')}</Muted>
                {mine.length === 0 ? (
                  <Muted>{t('studio.groups.noRoles')}</Muted>
                ) : (
                  <ul className={classes.plainList} aria-label={t('studio.groups.roles')}>
                    {mine.map((r) => (
                      <li key={r.id}>
                        <Text size="sm" ff="monospace" style={{ flex: 1 }}>
                          {r.role}
                        </Text>
                        {admin && (
                          <ConfirmAction
                            label={t('studio.groups.revoke')}
                            title={t('studio.groups.revokeTitle')}
                            message={t('studio.groups.revokeMessage', { role: r.role, name: g.name })}
                            confirmLabel={t('studio.groups.revoke')}
                            cancelLabel={t('app.cancel')}
                            buttonProps={{ size: 'compact-sm' }}
                            onConfirm={async () => {
                              await api.delete(`/studio/run-roles/${r.id}`);
                              notify(t('studio.groups.revoked'), 'green');
                              await refresh();
                            }}
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {admin && (
                  <Group gap="sm" align="flex-end" wrap="wrap">
                    <Autocomplete
                      label={t('studio.groups.grantRole')}
                      description={t('studio.groups.roleHelp')}
                      placeholder="finance.approver"
                      data={knownRoles.filter((k) => !mine.some((m) => m.role === k))}
                      value={role}
                      onChange={setRole}
                      dir="ltr"
                      style={{ flex: '1 1 14rem' }}
                    />
                    <Button
                      size="md"
                      variant="light"
                      disabled={!role.trim()}
                      loading={busy === 'role'}
                      onClick={() =>
                        void run(
                          async () => {
                            await api.post('/studio/run-roles', { role: role.trim(), groupId: g.id });
                            setRole('');
                          },
                          t('studio.groups.granted'),
                          'role',
                        )
                      }
                    >
                      {t('studio.groups.grant')}
                    </Button>
                  </Group>
                )}
              </Stack>
            </Card>
          </div>
        </>
      )}
    </QueryState>
  );
}
