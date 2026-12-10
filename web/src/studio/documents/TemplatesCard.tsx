import { Badge, Button, Card, Group, Modal, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconChevronRight, IconFileTypeDocx, IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import type { DocTemplate, ServiceTemplates } from '../../features/documents/api';
import classes from '../../features/documents/Documents.module.css';
import studio from '../Studio.module.css';

/** A template's page; `back` is where its back button returns (the service design steps, for example). */
export const templatePath = (app: string, code: string, id: string, back?: string) =>
  `/studio/apps/${app}/services/${code}/documents/${id}${back ? `?back=${encodeURIComponent(back)}` : ''}`;

/**
 * The Word documents a service produces when a request is approved: on the service's page, and as a
 * step while the service is designed (`embedded`, where the step already has the title; `back` brings
 * the template page back to that step).
 */
export function TemplatesCard({
  app,
  code,
  designer,
  embedded = false,
  back,
}: {
  app: string;
  code: string;
  designer: boolean;
  embedded?: boolean;
  back?: string;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['studio', 'documents', app, code],
    queryFn: () => api.get<ServiceTemplates>(`/studio/apps/${app}/services/${code}/documents`),
  });
  const list = q.data?.templates ?? [];
  const status = (tpl: DocTemplate) =>
    !tpl.active ? (
      <Badge color="sand" variant="light">
        {t('documents.studio.off')}
      </Badge>
    ) : tpl.published ? (
      <Badge color="green" variant="light">
        {t('documents.studio.inUse', { n: tpl.published.versionNo })}
      </Badge>
    ) : (
      <Badge color="yellow" variant="light">
        {t('documents.studio.notPublished')}
      </Badge>
    );
  return (
    <Card className={studio.panel} padding="lg">
      <Group justify={embedded ? 'flex-end' : 'space-between'} align="flex-start" mb="sm">
        {!embedded && (
          <Stack gap={2}>
            <Title order={2} size="h3">
              {t('documents.studio.title')}
            </Title>
            <Text size="sm" c="var(--app-text-muted)">
              {t('documents.studio.subtitle')}
            </Text>
          </Stack>
        )}
        {designer && (
          <Button variant="default" leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>
            {t('documents.studio.add')}
          </Button>
        )}
      </Group>
      {list.length === 0 ? (
        <Text size="sm" c="var(--app-text-muted)">
          {q.isLoading ? '…' : t('documents.studio.none')}
        </Text>
      ) : (
        list.map((tpl) => (
          <Link key={tpl.id} to={templatePath(app, code, tpl.id, back)} className={classes.docRow} style={{ color: 'inherit', textDecoration: 'none' }}>
            <span className={classes.docIcon} aria-hidden>
              <IconFileTypeDocx size={20} stroke={1.6} />
            </span>
            <Stack gap={2} miw={0} style={{ flex: 1 }}>
              <Text fw={600} truncate>
                <bdi>{(i18n.language === 'ar' && tpl.nameAr) || tpl.name}</bdi>
              </Text>
              <Group gap={6}>
                {status(tpl)}
                {tpl.draft && (
                  <Badge color="brand" variant="outline">
                    {t('documents.studio.draftOpen')}
                  </Badge>
                )}
                <Text size="xs" c="var(--app-text-muted)">
                  {(tpl.published ?? tpl.draft)?.fileName ?? t('documents.studio.noFile')}
                </Text>
              </Group>
            </Stack>
            <IconChevronRight size={18} className={studio.flipRtl} aria-hidden />
          </Link>
        ))
      )}
      {adding && <AddTemplate app={app} code={code} back={back} onClose={() => setAdding(false)} />}
    </Card>
  );
}

function AddTemplate({ app, code, back, onClose }: { app: string; code: string; back?: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const tpl = await api.post<DocTemplate>(`/studio/apps/${app}/services/${code}/documents`, {
        name: name.trim(),
        ...(nameAr.trim() ? { nameAr: nameAr.trim() } : {}),
      });
      await qc.invalidateQueries({ queryKey: ['studio', 'documents', app, code] });
      navigate(templatePath(app, code, tpl.id, back));
    } catch (err) {
      notify(errorMessage(err, t), 'red');
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={t('documents.studio.addTitle')} centered>
      <form onSubmit={(e) => void submit(e)}>
        <Stack>
          <TextInput
            label={t('documents.studio.nameEn')}
            placeholder={t('documents.studio.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            required
            data-autofocus
          />
          <TextInput
            label={t('documents.studio.nameAr')}
            placeholder="خطاب الموافقة على الإجازة"
            dir="rtl"
            value={nameAr}
            onChange={(e) => setNameAr(e.currentTarget.value)}
          />
          <Text size="xs" c="var(--app-text-muted)">
            {t('documents.studio.languageFromFile')}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('app.cancel')}
            </Button>
            <Button type="submit" loading={busy} disabled={!name.trim()}>
              {t('documents.studio.create')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
