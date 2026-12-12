import { Button, Card, Group, Stack, Switch, Table, Text, Title } from '@mantine/core';
import { IconArrowBackUp, IconPencil } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { formatDateTime } from '../app/format';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { ConfirmAction } from '../components/ConfirmAction';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { useUserNames } from '../components/useUserNames';
import { type Audience, can, type ChangeRequest, type ServiceDetailAdmin } from './api';
import { useGroups, VersionBadge } from './components';
import { changeRef } from './AppPage';
import { designPath } from './ChangePage';
import { ScanSettingsCard } from './ScanSettingsCard';
import { TemplatesCard } from './documents/TemplatesCard';
import { useStudioMe } from './StudioHome';
import classes from './Studio.module.css';

/** A service in the Catalog Manager: its versions (never deleted), who sees it, and one-step rollback. */
export function ServiceAdminPage() {
  const { t, i18n } = useTranslation();
  const { app = '', code = '' } = useParams();
  const { api, language } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useStudioMe();
  const q = useQuery({
    queryKey: ['studio', 'service', app, code],
    queryFn: () => api.get<ServiceDetailAdmin>(`/studio/apps/${app}/services/${code}`),
    staleTime: 0,
  });
  const d = q.data;
  const published = d?.versions.find((v) => v.status === 'published');
  const latest = published ?? d?.versions[0];
  const nameOf = useUserNames((d?.versions ?? []).flatMap((v) => [v.createdBy, v.publishedBy]));
  const groups = useGroups();
  const [busy, setBusy] = useState(false);
  const publisher = can(me.data, 'publisher', app);
  const designer = can(me.data, 'designer', app);

  const refresh = () => qc.invalidateQueries({ queryKey: ['studio'] });

  /** Opens a change request with a new draft of this service, starting from the published version. */
  const edit = async () => {
    if (!latest || !d) return;
    // A service has one draft at a time: continue in the change that holds it.
    if (d.openChange) return navigate(designPath(d.openChange.id, d.openChange.versionId));
    setBusy(true);
    try {
      const c = await api.post<ChangeRequest>(`/studio/apps/${app}/changes`, { title: t('studio.service.changeTitle', { name: latest.name }) });
      const next = await api.post<ChangeRequest>(`/studio/changes/${c.id}/services`, {
        code,
        sysClassName: latest.sysClassName,
        name: latest.name,
        nameAr: latest.nameAr ?? undefined,
        description: latest.description,
        descriptionAr: latest.descriptionAr ?? undefined,
        category: latest.category,
        categoryAr: latest.categoryAr ?? undefined,
        keywords: latest.keywords,
        formVersionId: latest.formVersionId,
        approvalDefinitionVersionId: latest.approvalDefinitionVersionId ?? undefined,
        defaultPriority: latest.defaultPriority,
        ...(latest.numberPrefix ? { numberPrefix: latest.numberPrefix } : {}),
        typeSettings: latest.typeSettings,
        payload: { audience: d.audience, active: latest.active },
      });
      const item = next.items.find((i) => i.kind === 'service')!;
      await refresh();
      navigate(designPath(c.id, item.versionId));
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };

  const rollback = async () => {
    const r = await api.post<{ versionNo: number; restoredFrom: number }>(`/studio/apps/${app}/services/${code}/rollback`);
    notify(t('studio.service.rolledBack', { from: r.restoredFrom, to: r.versionNo }), 'green');
    await refresh();
  };

  const setActive = async (active: boolean) => {
    try {
      await api.put(`/studio/apps/${app}/services/${code}/active`, { active });
      notify(active ? t('studio.service.activated') : t('studio.service.deactivated'));
      await refresh();
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };

  const audienceText = (a: Audience) =>
    a.kind === 'everyone'
      ? t('studio.audience.everyone')
      : a.kind === 'group'
        ? (groups.data?.find((g) => g.id === a.groupId)?.name ?? t('studio.audience.group'))
        : a.kind === 'role'
          ? `${t('studio.audience.role')}: ${a.role}`
          : t('studio.audience.company');

  return (
    <QueryState isLoading={q.isLoading} error={q.error} retry={() => void q.refetch()} notFound={t('studio.service.notFound')}>
      {d && latest && (
        <>
          <PageHeader
            back={{ to: `/studio/apps/${app}`, label: t('studio.service.backToApp') }}
            title={(i18n.language === 'ar' && latest.nameAr) || latest.name}
            subtitle={<bdi>{latest.description}</bdi>}
            actions={
              <>
                {designer && (
                  <Button leftSection={<IconPencil size={18} />} onClick={() => void edit()} loading={busy}>
                    {d.openChange ? t('studio.service.continueEdit', { ref: changeRef(d.openChange.id) }) : t('studio.service.edit')}
                  </Button>
                )}
                {publisher && d.canRollBack && (
                  <ConfirmAction
                    label={t('studio.service.rollback')}
                    title={t('studio.service.rollbackTitle')}
                    message={t('studio.service.rollbackMessage')}
                    confirmLabel={t('studio.service.rollback')}
                    cancelLabel={t('app.cancel')}
                    onConfirm={rollback}
                    color="brand"
                    icon={<IconArrowBackUp size={18} />}
                    buttonProps={{ variant: 'default' }}
                  />
                )}
              </>
            }
          />
          <Stack gap="lg">
            <Card className={classes.panel}>
              <Group justify="space-between" align="flex-start" gap="lg">
                <Stack gap={4}>
                  <Text size="xs" c="var(--app-text-muted)" fw={500}>
                    {t('studio.service.audience')}
                  </Text>
                  <Text>{d.audience.length ? d.audience.map(audienceText).join(' · ') : t('studio.audience.nobody')}</Text>
                </Stack>
                <Switch
                  label={t('studio.service.active')}
                  description={t('studio.service.activeHelp')}
                  checked={latest.active}
                  disabled={!publisher}
                  onChange={(e) => void setActive(e.currentTarget.checked)}
                />
              </Group>
            </Card>
            <ScanSettingsCard code={code} canEdit={can(me.data, 'admin')} />
            <TemplatesCard app={app} code={code} designer={designer} />
            <Card className={classes.panel} padding={0}>
              <Title order={2} size="h3" p="lg" pb="sm">
                {t('studio.service.history')}
              </Title>
              <Table.ScrollContainer minWidth={560}>
                <Table verticalSpacing="sm" horizontalSpacing="lg">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t('studio.service.version')}</Table.Th>
                      <Table.Th>{t('studio.app.name')}</Table.Th>
                      <Table.Th>{t('studio.service.madeBy')}</Table.Th>
                      <Table.Th>{t('studio.service.publishedBy')}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {d.versions.map((v) => (
                      <Table.Tr key={v.id}>
                        <Table.Td>
                          <VersionBadge status={v.status} versionNo={v.versionNo} />
                        </Table.Td>
                        <Table.Td>
                          <bdi>{(i18n.language === 'ar' && v.nameAr) || v.name}</bdi>
                        </Table.Td>
                        <Table.Td>
                          <Text size="sm">{nameOf(v.createdBy)}</Text>
                          <Text size="xs" c="var(--app-text-muted)">
                            {formatDateTime(v.createdAt, language)}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          {v.publishedBy ? (
                            <>
                              <Text size="sm">{nameOf(v.publishedBy)}</Text>
                              <Text size="xs" c="var(--app-text-muted)">
                                {formatDateTime(v.publishedAt, language)}
                              </Text>
                            </>
                          ) : (
                            '—'
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Card>
          </Stack>
        </>
      )}
    </QueryState>
  );
}
