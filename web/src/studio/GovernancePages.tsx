import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  VisuallyHidden,
} from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate, formatDateTime } from '../app/format';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { ConfirmAction } from '../components/ConfirmAction';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { UserPicker } from '../features/service/UserPicker';
import type { AuditEntry, RoleAssignment, StudioApp, StudioRole } from './api';
import { GroupPicker } from './components';
import classes from './Studio.module.css';

const ROLES: StudioRole[] = ['admin', 'designer', 'publisher', 'auditor'];

function useApps() {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps') });
}

/** Who may design, publish, administer or audit, where, and until when (every grant ends). */
export function RolesPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [show, setShow] = useState<'active' | 'all'>('active');
  const [granting, setGranting] = useState(false);
  const q = useQuery({ queryKey: ['studio', 'roles'], queryFn: () => api.get<RoleAssignment[]>('/studio/roles') });
  const apps = useApps();
  const appName = (code: string | null) => {
    if (!code) return t('studio.roles.allApps');
    const a = apps.data?.find((x) => x.code === code);
    return (i18n.language === 'ar' && a?.nameAr) || a?.name || code;
  };
  const rows = (q.data ?? []).filter((r) => show === 'all' || r.active);
  return (
    <>
      <PageHeader
        back={{ to: '/studio', label: t('studio.title') }}
        title={t('studio.roles.title')}
        subtitle={t('studio.roles.subtitle')}
        actions={
          <Button leftSection={<IconPlus size={18} />} onClick={() => setGranting(true)}>
            {t('studio.roles.grant')}
          </Button>
        }
      />
      <Card className={classes.panel}>
        <Stack gap="md">
          <SegmentedControl
            value={show}
            onChange={(v) => setShow(v as 'active' | 'all')}
            data={[
              { value: 'active', label: t('studio.roles.active') },
              { value: 'all', label: t('studio.roles.all') },
            ]}
            w="fit-content"
          />
          <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
            {rows.length === 0 ? (
              <EmptyState title={t('studio.roles.empty')} />
            ) : (
              <Table.ScrollContainer minWidth={640}>
                <Table verticalSpacing="sm" striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t('studio.roles.who')}</Table.Th>
                      <Table.Th>{t('studio.roles.role')}</Table.Th>
                      <Table.Th>{t('studio.roles.scope')}</Table.Th>
                      <Table.Th>{t('studio.roles.until')}</Table.Th>
                      <Table.Th>
                        <VisuallyHidden>{t('studio.common.actions')}</VisuallyHidden>
                      </Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r) => (
                      <Table.Tr key={r.id}>
                        <Table.Td>
                          <Text size="sm" fw={500}>
                            {r.userName ?? r.groupName}
                          </Text>
                          <Text size="xs" c="var(--app-text-muted)">
                            {r.userId ? t('studio.roles.person') : t('studio.roles.groupKind')}
                            {r.reason ? ` · ${r.reason}` : ''}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Badge variant="light">{t(`studio.role.${r.role}`)}</Badge>
                        </Table.Td>
                        <Table.Td>
                          <Text size="sm">{appName(r.appCode)}</Text>
                          {r.serviceCode && (
                            <Text size="xs" ff="monospace" c="var(--app-text-muted)">
                              {r.serviceCode}
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          {r.revokedAt ? (
                            <Badge color="red" variant="light">
                              {t('studio.roles.revokedOn', { date: formatDate(r.revokedAt, i18n.language) })}
                            </Badge>
                          ) : (
                            <Text size="sm">{formatDate(r.validUntil, i18n.language)}</Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          {r.active && (
                            <ConfirmAction
                              label={t('studio.roles.revoke')}
                              title={t('studio.roles.revokeTitle')}
                              message={t('studio.roles.revokeMessage', { name: r.userName ?? r.groupName, role: t(`studio.role.${r.role}`) })}
                              confirmLabel={t('studio.roles.revoke')}
                              cancelLabel={t('app.cancel')}
                              buttonProps={{ size: 'compact-sm' }}
                              onConfirm={async () => {
                                await api.post(`/studio/roles/${r.id}/revoke`, {});
                                notify(t('studio.roles.revoked'), 'green');
                                await qc.invalidateQueries({ queryKey: ['studio'] });
                              }}
                            />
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
      {granting && <GrantModal apps={apps.data ?? []} onClose={() => setGranting(false)} />}
    </>
  );
}

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

function GrantModal({ apps, onClose }: { apps: StudioApp[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [role, setRole] = useState<StudioRole>('designer');
  const [to, setTo] = useState<'user' | 'group'>('user');
  const [userId, setUserId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [appCode, setAppCode] = useState<string>('');
  const [serviceCode, setServiceCode] = useState('');
  const [until, setUntil] = useState(inDays(90));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const who = to === 'user' ? userId : groupId;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/studio/roles', {
        role,
        ...(to === 'user' ? { userId } : { groupId }),
        ...(appCode ? { appCode } : {}),
        ...(appCode && serviceCode.trim() ? { serviceCode: serviceCode.trim() } : {}),
        validUntil: new Date(`${until}T23:59:59`).toISOString(),
        reason,
      });
      notify(t('studio.roles.granted'), 'green');
      await qc.invalidateQueries({ queryKey: ['studio'] });
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={t('studio.roles.grant')} size="lg">
      <Stack gap="sm">
        <Select
          label={t('studio.roles.role')}
          data={ROLES.map((r) => ({ value: r, label: `${t(`studio.role.${r}`)} · ${t(`studio.roleHelp.${r}`)}` }))}
          value={role}
          onChange={(v) => v && setRole(v as StudioRole)}
          allowDeselect={false}
        />
        <SegmentedControl
          value={to}
          onChange={(v) => setTo(v as 'user' | 'group')}
          data={[
            { value: 'user', label: t('studio.roles.toPerson') },
            { value: 'group', label: t('studio.roles.toGroup') },
          ]}
          w="fit-content"
        />
        {to === 'user' ? (
          <UserPicker label={t('studio.roles.person')} value={userId} onChange={setUserId} required />
        ) : (
          <GroupPicker label={t('studio.roles.groupKind')} value={groupId} onChange={setGroupId} required />
        )}
        <Select
          label={t('studio.roles.scope')}
          data={[
            { value: '', label: t('studio.roles.allApps') },
            ...apps.map((a) => ({ value: a.code, label: (i18n.language === 'ar' && a.nameAr) || a.name })),
          ]}
          value={appCode}
          onChange={(v) => setAppCode(v ?? '')}
          allowDeselect={false}
        />
        {appCode && (
          <TextInput
            label={t('studio.roles.service')}
            description={t('studio.roles.serviceHelp')}
            value={serviceCode}
            onChange={(e) => setServiceCode(e.currentTarget.value)}
            dir="ltr"
          />
        )}
        <TextInput
          type="date"
          label={t('studio.roles.until')}
          description={t('studio.roles.untilHelp')}
          value={until}
          onChange={(e) => setUntil(e.currentTarget.value)}
          min={inDays(1)}
          max={inDays(365)}
          required
        />
        <Textarea label={t('studio.roles.reason')} value={reason} onChange={(e) => setReason(e.currentTarget.value)} maxLength={500} />
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button onClick={() => void submit()} loading={busy} disabled={!who || !until}>
            {t('studio.roles.grant')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Everything done in the Studio: who did what, when, to which item (append-only). */
export function AuditPage() {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const apps = useApps();
  const [app, setApp] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['studio', 'audit', app],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api.get<AuditEntry[]>('/studio/audit', { ...(app ? { app } : {}), ...(pageParam ? { before: pageParam } : {}), limit: 50 }),
    getNextPageParam: (last) => (last.length === 50 ? last[last.length - 1]!.at : null),
  });
  const rows = q.data?.pages.flat() ?? [];
  return (
    <>
      <PageHeader back={{ to: '/studio', label: t('studio.title') }} title={t('studio.audit.title')} subtitle={t('studio.audit.subtitle')} />
      <Card className={classes.panel}>
        <Stack gap="md">
          <Select
            label={t('studio.audit.app')}
            data={[
              { value: '', label: t('studio.roles.allApps') },
              ...(apps.data ?? []).map((a) => ({ value: a.code, label: (i18n.language === 'ar' && a.nameAr) || a.name })),
            ]}
            value={app}
            onChange={(v) => setApp(v ?? '')}
            allowDeselect={false}
            maw={320}
          />
          <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
            {rows.length === 0 ? (
              <EmptyState title={t('studio.audit.empty')} />
            ) : (
              <Table.ScrollContainer minWidth={640}>
                <Table verticalSpacing="sm" striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t('studio.audit.when')}</Table.Th>
                      <Table.Th>{t('studio.audit.who')}</Table.Th>
                      <Table.Th>{t('studio.audit.what')}</Table.Th>
                      <Table.Th>{t('studio.audit.item')}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r) => (
                      <Table.Tr key={r.id}>
                        <Table.Td>
                          <Text size="sm">{formatDateTime(r.at, i18n.language)}</Text>
                        </Table.Td>
                        <Table.Td>
                          <Text size="sm">{r.actorName}</Text>
                        </Table.Td>
                        <Table.Td>
                          <Text size="sm">{t(`studio.audit.action.${r.action}`, r.action)}</Text>
                        </Table.Td>
                        <Table.Td>
                          {r.entityCode ? (
                            <Code className={classes.mono}>
                              {r.entityKind ? `${t(`studio.kind.${r.entityKind}`, r.entityKind)}: ` : ''}
                              {r.entityCode}
                            </Code>
                          ) : (
                            <Text size="sm" c="var(--app-text-muted)">
                              {r.appCode ?? '—'}
                            </Text>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
            {q.hasNextPage && (
              <Group justify="center">
                <Button variant="default" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
                  {t('studio.audit.more')}
                </Button>
              </Group>
            )}
          </QueryState>
        </Stack>
      </Card>
    </>
  );
}
