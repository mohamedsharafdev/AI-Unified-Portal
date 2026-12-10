import { Badge, Button, Card, Menu, Popover, Stack, Text, Title } from '@mantine/core';
import { IconChecks, IconChevronDown, IconFileTypePdf } from '@tabler/icons-react';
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

/** The documents of a completed request (shared by the card and the PDF button by the title). */
export function useRequestDocuments(taskId: string, completed: boolean) {
  const { api } = useSession();
  const q = useQuery({
    queryKey: ['documents', taskId],
    queryFn: () => api.get<GeneratedDocument[]>(`/documents/tasks/${taskId}`),
    enabled: completed,
    // Made a moment after approval: look again for a short while.
    refetchInterval: (s) => (s.state.data?.length || s.state.dataUpdateCount > 24 ? false : 5_000),
  });
  return completed ? (q.data ?? []) : [];
}

/** Downloads a document's PDF (the only form people get: locked against changes). */
export function useDownloadPdf() {
  const { t } = useTranslation();
  const { api } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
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
  return { busy, download };
}

const docName = (d: GeneratedDocument) => d.fileName.replace(/\.docx$/i, '');

/** Next to Print, once the request is complete: the signed document as PDF (a menu when there are several). */
export function DocumentPdfButton({ taskId, completed, className }: { taskId: string; completed: boolean; className?: string }) {
  const { t } = useTranslation();
  const ready = useRequestDocuments(taskId, completed).filter((d) => d.status === 'ready' && d.hasPdf);
  const { busy, download } = useDownloadPdf();
  if (!ready.length) return null;
  if (ready.length === 1) {
    const d = ready[0]!;
    return (
      <Button
        leftSection={<IconFileTypePdf size={16} />}
        loading={busy === d.id}
        onClick={() => void download(d)}
        className={className}
        aria-label={t('documents.request.downloadPdfNamed', { name: docName(d) })}
      >
        {t('documents.request.downloadPdf')}
      </Button>
    );
  }
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <Button leftSection={<IconFileTypePdf size={16} />} rightSection={<IconChevronDown size={14} />} loading={!!busy} className={className}>
          {t('documents.request.downloadPdf')}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {ready.map((d) => (
          <Menu.Item key={d.id} leftSection={<IconFileTypePdf size={16} />} onClick={() => void download(d)}>
            <bdi>{docName(d)}</bdi>
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * The documents made when the request was approved, with who approved at each stage, and their PDF.
 * Shown once the request is complete; while the worker is still making them, it looks again.
 */
export function RequestDocuments({ taskId, completed }: { taskId: string; completed: boolean }) {
  const { t, i18n } = useTranslation();
  const docs = useRequestDocuments(taskId, completed);
  const { busy, download } = useDownloadPdf();
  if (!docs.length) return null;

  return (
    <Card className={classes.card} padding="lg" withBorder component="section" aria-labelledby="docs-title">
      <Title order={2} size="h4" id="docs-title" mb={4}>
        {t('documents.request.title')}
      </Title>
      <Text size="sm" c="var(--app-text-muted)" mb="xs">
        {t('documents.request.hint')}
      </Text>
      {docs.map((d) => {
        const name = docName(d);
        return (
          <div key={d.id} className={classes.docRow}>
            <span className={classes.docIcon} aria-hidden>
              <IconFileTypePdf size={20} stroke={1.6} />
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
            {d.status === 'ready' &&
              (d.hasPdf ? (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconFileTypePdf size={14} />}
                  loading={busy === d.id}
                  onClick={() => void download(d)}
                  aria-label={t('documents.request.downloadPdfNamed', { name })}
                >
                  {t('documents.request.pdf')}
                </Button>
              ) : (
                <Badge color="sand" variant="light">
                  {t('documents.request.noPdf')}
                </Badge>
              ))}
          </div>
        );
      })}
    </Card>
  );
}
