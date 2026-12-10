import { Badge, Button, Card, Group, Popover, Stack, Text, Title } from '@mantine/core';
import { IconDownload, IconFileTypeDocx, IconSignature } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, formatNumber } from '../../app/format';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';
import type { GeneratedDocument } from './api';
import classes from './Documents.module.css';
import { downloadFile } from './download';

/**
 * The Word documents made when the request was approved, with who signed them.
 * Shown only for approved requests; while the worker is still making them, it looks again.
 */
export function RequestDocuments({ taskId, approved }: { taskId: string; approved: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['documents', taskId],
    queryFn: () => api.get<GeneratedDocument[]>(`/documents/tasks/${taskId}`),
    enabled: approved,
    // Made a moment after approval: look again for a short while.
    refetchInterval: (s) => (s.state.data?.length || s.state.dataUpdateCount > 12 ? false : 5_000),
  });
  const docs = q.data ?? [];
  if (!approved || !docs.length) return null;

  const download = async (d: GeneratedDocument) => {
    setBusy(d.id);
    try {
      await downloadFile(api, `/documents/${d.id}/file`);
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className={classes.card} padding="lg" withBorder component="section" aria-labelledby="docs-title">
      <Title order={2} size="h4" id="docs-title" mb={4}>
        {t('documents.request.title')}
      </Title>
      <Text size="sm" c="var(--app-text-muted)" mb="xs">
        {t('documents.request.hint')}
      </Text>
      {docs.map((d) => (
        <div key={d.id} className={classes.docRow}>
          <span className={classes.docIcon} aria-hidden>
            <IconFileTypeDocx size={20} stroke={1.6} />
          </span>
          <Stack gap={2} miw={0} style={{ flex: 1 }}>
            <Text size="sm" fw={600} lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
              <bdi>{d.fileName.replace(/\.docx$/i, '')}</bdi>
            </Text>
            <Group gap={6}>
              {d.status === 'ready' ? (
                <Popover width={280} position="bottom" withArrow shadow="md">
                  <Popover.Target>
                    <Button variant="transparent" size="compact-xs" px={0} leftSection={<IconSignature size={14} />}>
                      {t('documents.request.signers', { count: d.signers.length, n: formatNumber(d.signers.length, i18n.language) })}
                    </Button>
                  </Popover.Target>
                  <Popover.Dropdown>
                    <ul className={classes.signers}>
                      {d.signers.map((s) => (
                        <li key={s.userId + s.signedAt}>
                          <Text size="sm" fw={500}>
                            <bdi>{s.name}</bdi>
                          </Text>
                          <Text size="xs" c="var(--app-text-muted)" mb={6}>
                            {[s.stage, s.department, formatDateTime(s.signedAt, i18n.language)]
                              .filter(Boolean)
                              .map((part, i) => (
                                <span key={i}>
                                  {i > 0 && ' · '}
                                  <bdi>{part}</bdi>
                                </span>
                              ))}
                            {!s.signature && ` · ${t('documents.request.noSignature')}`}
                          </Text>
                        </li>
                      ))}
                    </ul>
                  </Popover.Dropdown>
                </Popover>
              ) : (
                <Badge color="red" variant="light" title={d.error}>
                  {t('documents.request.failed')}
                </Badge>
              )}
              <Text size="xs" c="var(--app-text-muted)">
                {d.locale === 'ar' ? 'العربية' : 'English'}
              </Text>
            </Group>
          </Stack>
          {d.status === 'ready' && (
            <Button
              variant="light"
              size="xs"
              leftSection={<IconDownload size={14} />}
              loading={busy === d.id}
              onClick={() => void download(d)}
              aria-label={t('documents.request.downloadNamed', { name: d.fileName })}
            >
              {t('documents.request.download')}
            </Button>
          )}
        </div>
      ))}
    </Card>
  );
}
