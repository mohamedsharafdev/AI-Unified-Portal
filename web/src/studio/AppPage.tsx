import { Badge, Button, FileButton, Group, Menu, Tabs } from '@mantine/core';
import { IconChevronDown, IconDownload, IconPlus, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { formatDate } from '../app/format';
import { notify } from '../app/notify';
import { useSession } from '../app/session';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';
import { errorMessage, QueryState } from '../components/QueryState';
import { RecordList } from '../components/RecordList';
import { useUserNames } from '../components/useUserNames';
import { can, type ChangeRequest, type ServiceSummary, type StudioApp } from './api';
import { ChangeBadge, VersionBadge } from './components';
import { useStudioMe } from './StudioHome';

export function useApp(code: string) {
  const { api } = useSession();
  return useQuery({ queryKey: ['studio', 'apps'], queryFn: () => api.get<StudioApp[]>('/studio/apps'), select: (apps) => apps.find((a) => a.code === code) });
}

/** Starts a change request and opens it (every edit in the Studio happens inside one). */
export function useStartChange(app: string) {
  const { api } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  return async (title: string) => {
    const c = await api.post<ChangeRequest>(`/studio/apps/${app}/changes`, { title });
    await qc.invalidateQueries({ queryKey: ['studio'] });
    navigate(`/studio/changes/${c.id}`);
    return c;
  };
}

/** One application in the Studio: its services (Catalog Manager) and its change requests. */
export function AppPage() {
  const { t, i18n } = useTranslation();
  const { app = '' } = useParams();
  const { api, language } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'services';
  const me = useStudioMe();
  const a = useApp(app);
  const services = useQuery({ queryKey: ['studio', 'services', app], queryFn: () => api.get<ServiceSummary[]>(`/studio/apps/${app}/services`) });
  const changes = useQuery({ queryKey: ['studio', 'changes', app], queryFn: () => api.get<ChangeRequest[]>(`/studio/apps/${app}/changes`), staleTime: 0 });
  const nameOf = useUserNames((changes.data ?? []).map((c) => c.createdBy));
  const start = useStartChange(app);
  const designer = can(me.data, 'designer', app);
  const [busy, setBusy] = useState(false);

  const newService = async () => {
    setBusy(true);
    try {
      const c = await start(t('studio.app.newServiceTitle'));
      navigate(`/studio/changes/${c.id}?add=service`);
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File | null) => {
    if (!file) return;
    try {
      const pkg = JSON.parse(await file.text()) as unknown;
      const c = await api.post<ChangeRequest>(`/studio/apps/${app}/import`, { package: pkg, title: t('studio.app.importTitle', { name: file.name }) });
      notify(t('studio.app.imported'), 'green');
      navigate(`/studio/changes/${c.id}`);
    } catch (e) {
      notify(e instanceof SyntaxError ? t('studio.app.notJson') : errorMessage(e, t), 'red');
    }
  };

  const exportAll = async () => {
    const pkg = await api.get<unknown>(`/studio/apps/${app}/export`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${app}-services-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const title = a.data ? (i18n.language === 'ar' && a.data.nameAr) || a.data.name : app;
  return (
    <>
      <PageHeader
        eyebrow={t('studio.title')}
        title={title}
        subtitle={a.data?.description}
        actions={
          <Group gap="sm">
            {designer && (
              <Button leftSection={<IconPlus size={18} />} onClick={() => void newService()} loading={busy}>
                {t('studio.app.newService')}
              </Button>
            )}
            <Menu position="bottom-end" shadow="md">
              <Menu.Target>
                <Button variant="default" rightSection={<IconChevronDown size={16} />}>
                  {t('studio.app.more')}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconDownload size={16} />} onClick={() => void exportAll()}>
                  {t('studio.app.export')}
                </Menu.Item>
                {designer && (
                  <FileButton onChange={(f) => void importFile(f)} accept="application/json,.json">
                    {(props) => (
                      <Menu.Item {...props} closeMenuOnClick={false} leftSection={<IconUpload size={16} />}>
                        {t('studio.app.import')}
                      </Menu.Item>
                    )}
                  </FileButton>
                )}
              </Menu.Dropdown>
            </Menu>
          </Group>
        }
      />
      <Tabs value={tab} onChange={(v) => setParams(v === 'services' ? {} : { tab: v ?? 'services' }, { replace: true })} keepMounted={false}>
        <Tabs.List mb="lg">
          <Tabs.Tab value="services">{t('studio.app.services')}</Tabs.Tab>
          <Tabs.Tab
            value="changes"
            rightSection={
              (a.data?.openChanges ?? 0) > 0 ? (
                <Badge size="sm" circle color="blue">
                  {a.data?.openChanges}
                </Badge>
              ) : undefined
            }
          >
            {t('studio.app.changes')}
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="services">
          <QueryState isLoading={services.isLoading} error={services.error} retry={() => void services.refetch()}>
            {services.data?.length === 0 ? (
              <EmptyState title={t('studio.app.noServices')} hint={designer ? t('studio.app.noServicesHint') : undefined} />
            ) : (
              <RecordList
                label={t('studio.app.services')}
                headings={{ number: t('studio.app.code'), title: t('studio.app.name'), status: t('studio.app.status'), date: t('studio.app.published') }}
                rows={(services.data ?? []).map((s) => ({
                  id: s.code,
                  href: `/studio/apps/${app}/services/${s.code}`,
                  number: s.code,
                  title: (i18n.language === 'ar' && s.nameAr) || s.name,
                  meta: [s.category, !s.active && t('studio.app.inactive'), s.drafts.length > 0 && t('studio.app.hasDraft')].filter(Boolean).join(' · '),
                  status: s.published ? <VersionBadge status="published" versionNo={s.published.versionNo} /> : <VersionBadge status="draft" />,
                  date: formatDate(s.published?.publishedAt, language),
                }))}
              />
            )}
          </QueryState>
        </Tabs.Panel>
        <Tabs.Panel value="changes">
          <QueryState isLoading={changes.isLoading} error={changes.error} retry={() => void changes.refetch()}>
            {changes.data?.length === 0 ? (
              <EmptyState title={t('studio.app.noChanges')} />
            ) : (
              <RecordList
                label={t('studio.app.changes')}
                headings={{
                  number: t('studio.change.reference'),
                  title: t('studio.change.titleLabel'),
                  status: t('studio.app.status'),
                  date: t('studio.change.created'),
                }}
                rows={(changes.data ?? []).map((c) => ({
                  id: c.id,
                  href: `/studio/changes/${c.id}`,
                  number: changeRef(c.id),
                  title: c.title,
                  meta: `${nameOf(c.createdBy)} · ${t(`studio.change.originShort.${c.origin}`)}`,
                  status: <ChangeBadge status={c.status} />,
                  date: formatDate(c.createdAt, language),
                }))}
              />
            )}
          </QueryState>
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

/** Short reference of a change request for lists and headers. */
export const changeRef = (id: string) => `CR-${id.slice(-6).toUpperCase()}`;
