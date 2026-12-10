import { Badge, Button, Card, Group, Popover, Stack, Text, Title } from '@mantine/core';
import { IconChecks, IconFileTypeDocx, IconFileTypePdf } from '@tabler/icons-react';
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

type Format = 'pdf' | 'docx';

/**
 * The documents made when the request was approved: PDF to read and print, Word to edit, and who
 * approved at each stage. Shown once the request is complete; while the worker is still making
 * them, it looks again for a short while.
 */
export function RequestDocuments({ taskId, completed }: { taskId: string; completed: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['documents', taskId],
    queryFn: () => api.get<GeneratedDocument[]>(`/documents/tasks/${taskId}`),
    enabled: completed,
    refetchInterval: (s) => (s.state.data?.length || s.state.dataUpdateCount > 12 ? false : 5_000),
  });
  const docs = q.data ?? [];
  if (!completed || !docs.length) return null;

  const download = async (d: GeneratedDocument, format: Format) => {
    setBusy(`${d.id}:${format}`);
    try {
      await downloadFile(api, `/documents/${d.id}/file?format=${format}`);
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
      {docs.map((d) => {
        const name = d.fileName.replace(/\.docx$/i, '');
        return (
          <div key={d.id} className={classes.docItem}>
            <div className={classes.docHead}>
              <span className={classes.docIcon} aria-hidden>
                {d.hasPdf ? <IconFileTypePdf size={20} stroke={1.6} /> : <IconFileTypeDocx size={20} stroke={1.6} />}
              </span>
              <Stack gap={2} miw={0} style={{ flex: 1 }}>
                <Text size="sm" fw={600} lineClamp={2} style={{ overflowWrap: 'anywhere' }}>
                  <bdi>{name}</bdi>
                </Text>
                {d.status === 'ready' ? (
                  <Popover width={280} position="bottom-start" withArrow shadow="md">
                    <Popover.Target>
                      <Button variant="transparent" size="compact-xs" px={0} leftSection={<IconChecks size={14} />} style={{ alignSelf: 'flex-start' }}>
                        {t('documents.request.approvals', { count: d.signers.length, n: formatNumber(d.signers.length, i18n.language) })}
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
                              {[s.stage, s.department, formatDateTime(s.signedAt, i18n.language)].filter(Boolean).map((part, i) => (
                                <span key={i}>
                                  {i > 0 && ' · '}
                                  <bdi>{part}</bdi>
                                </span>
                              ))}
                            </Text>
                          </li>
                        ))}
                      </ul>
                    </Popover.Dropdown>
                  </Popover>
                ) : (
                  <Badge color="red" variant="light" title={d.error} style={{ alignSelf: 'flex-start' }}>
                    {t('documents.request.failed')}
                  </Badge>
                )}
              </Stack>
            </div>
            {d.status === 'ready' && (
              <Group gap="xs" className={classes.docActions}>
                {d.hasPdf && (
                  <Button
                    size="xs"
                    leftSection={<IconFileTypePdf size={14} />}
                    loading={busy === `${d.id}:pdf`}
                    onClick={() => void download(d, 'pdf')}
                    aria-label={t('documents.request.downloadPdfNamed', { name })}
                  >
                    {t('documents.request.downloadPdf')}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant={d.hasPdf ? 'default' : 'filled'}
                  leftSection={<IconFileTypeDocx size={14} />}
                  loading={busy === `${d.id}:docx`}
                  onClick={() => void download(d, 'docx')}
                  aria-label={t('documents.request.downloadWordNamed', { name })}
                >
                  {t('documents.request.downloadWord')}
                </Button>
              </Group>
            )}
          </div>
        );
      })}
    </Card>
  );
}
