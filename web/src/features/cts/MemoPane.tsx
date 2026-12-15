import { ActionIcon, Badge, Group, Text, Tooltip } from '@mantine/core';
import { IconArrowsMaximize, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { useMarkSeen } from '../../components/useMarkSeen';
import { QueryState } from '../../components/QueryState';
import classes from './MemoPane.module.css';
import { MemoPreview } from './MemoPreview';
import { type MemoView, memoPath, previewStamp } from './types';
import { useRecipientCopy } from './useRecipientCopy';

/**
 * A memo beside the inbox (one click): the memo itself, nothing else. Deciding, marking done
 * and the details are on the full memo page (double click, or the open button).
 */
export function MemoPane({ id, onClose }: { id: string; onClose?: () => void }) {
  const { t } = useTranslation();
  const { api } = useSession();
  const memo = useQuery({
    queryKey: ['cts', 'memo', id],
    queryFn: () => api.get<MemoView>(`/cts/letters/${id}`),
    staleTime: 0,
    // A decision moves the memo on a moment later (number, state): follow it.
    refetchInterval: (q) => (q.state.data?.ctsState === 'awaiting_approval' ? 10_000 : false),
  });
  useMarkSeen(id, memo.data?.id);
  return (
    <QueryState isLoading={memo.isLoading} error={memo.error} retry={() => void memo.refetch()} notFound={t('cts.notFound')}>
      {memo.data && <Pane key={memo.data.id} m={memo.data} onClose={onClose} />}
    </QueryState>
  );
}

function Pane({ m, onClose }: { m: MemoView; onClose?: () => void }) {
  const { t } = useTranslation();
  // Opening the memo here is reading it: a recipient's copy is marked read.
  useRecipientCopy(m, () => undefined);
  return (
    <div className={classes.pane}>
      <Group justify="space-between" gap="sm" wrap="nowrap" className={classes.head}>
        <Group gap={10} wrap="nowrap" miw={0}>
          {m.referenceNo ? (
            <Text span ff="monospace" fw={600} c="var(--mantine-color-brand-7)" data-ltr-number className={classes.ref}>
              {m.referenceNo}
            </Text>
          ) : (
            <Badge variant="light" color="sand" className={classes.ref}>
              {t('cts.state.draft')}
            </Badge>
          )}
          <Text fw={600} truncate="end" miw={0}>
            <bdi>{m.subject}</bdi>
          </Text>
        </Group>
        <Group gap={4} wrap="nowrap">
          <Tooltip label={t('cts.pane.openFull')}>
            <ActionIcon component={Link} to={memoPath(m.id)} variant="subtle" size="lg" aria-label={t('cts.pane.openFull')}>
              <IconArrowsMaximize size={18} />
            </ActionIcon>
          </Tooltip>
          {onClose && (
            <Tooltip label={t('inbox.closePreview')}>
              <ActionIcon variant="subtle" size="lg" onClick={onClose} aria-label={t('inbox.closePreview')}>
                <IconX size={18} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Group>

      {m.currentVersion ? (
        <div className={classes.preview}>
          <MemoPreview id={m.id} stamp={previewStamp(m)} fit="width" />
        </div>
      ) : (
        <Text size="sm" c="dimmed" ta="center" py="xl">
          {t('cts.pane.noFile')}
        </Text>
      )}
    </div>
  );
}
