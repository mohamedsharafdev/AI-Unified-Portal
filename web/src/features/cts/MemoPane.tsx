import { ActionIcon, Alert, Badge, Button, Group, Stack, Text, Title, Tooltip } from '@mantine/core';
import { IconArrowsMaximize, IconCheck, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import type { ApprovalView } from '../../api/types';
import { formatDate } from '../../app/format';
import { useSession } from '../../app/session';
import { QueryState } from '../../components/QueryState';
import { useUserNames } from '../../components/useUserNames';
import { DecisionPanel } from '../request/DecisionPanel';
import { waited } from '../inbox/quick';
import classes from './MemoPane.module.css';
import { MemoPreview } from './MemoPreview';
import { type MemoView, memoPath, previewStamp, priorityKey } from './types';
import { useRecipientCopy } from './useRecipientCopy';

/**
 * A memo beside the inbox (one click): what it is, why it is here, the action it asks for
 * (decide, or mark done), and the memo itself. A double click opens the full memo page.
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
  return (
    <QueryState isLoading={memo.isLoading} error={memo.error} retry={() => void memo.refetch()} notFound={t('cts.notFound')}>
      {memo.data && <Pane key={memo.data.id} m={memo.data} onClose={onClose} />}
    </QueryState>
  );
}

function Pane({ m, onClose }: { m: MemoView; onClose?: () => void }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const { api } = useSession();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const approval = useQuery({
    queryKey: ['tasks', 'approval', m.id],
    queryFn: async () => {
      try {
        return await api.get<ApprovalView>(`/workflows/${m.id}`);
      } catch (e) {
        // A recipient does not see the approval itself.
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null;
        throw e;
      }
    },
    enabled: m.state !== 'draft',
  });
  const nameOf = useUserNames([m.author.userId, approval.data?.myPendingStep?.onBehalfOf]);
  const { mine, markDone, finishing } = useRecipientCopy(m, setError);
  const pending = approval.data?.myPendingStep ?? null;
  const name = (x: { name: string | null; nameAr: string | null }) => (lng === 'ar' && x.nameAr) || x.name || '';
  const list = (kind: 'to' | 'cc') =>
    m.recipients
      .filter((r) => r.kind === kind)
      .map(name)
      .join(lng === 'ar' ? '، ' : ', ');
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    await qc.invalidateQueries({ queryKey: ['cts', 'memo', m.id] });
  };
  const facts: [string, string][] = [
    [t('cts.details.from'), name(m.from)],
    [t('cts.details.to'), list('to') || '—'],
    ...(list('cc') ? ([[t('cts.details.cc'), list('cc')]] as [string, string][]) : []),
    [t('cts.details.priority'), t(`cts.priority.${priorityKey(m.priority)}`)],
    [t('cts.details.privacy'), t(`cts.privacy.${m.classification}`)],
    [t('cts.details.date'), formatDate(m.documentDate, lng)],
  ];

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start" gap="sm" wrap="nowrap" className={classes.head}>
        <Stack gap={4} miw={0}>
          <Group gap={8}>
            {m.referenceNo ? (
              <Text span ff="monospace" fw={600} c="var(--mantine-color-brand-7)" data-ltr-number>
                {m.referenceNo}
              </Text>
            ) : (
              <Badge variant="light" color="sand">
                {t('cts.state.draft')}
              </Badge>
            )}
            <Text span size="sm" c="var(--app-text-muted)">
              {t(`cts.state.${m.ctsState}`)}
            </Text>
          </Group>
          <Title order={2} size="h3">
            <bdi>{m.subject}</bdi>
          </Title>
          <Text size="sm" c="var(--app-text-muted)">
            <bdi>{m.author.name || nameOf(m.author.userId)}</bdi> · {waited(now - Date.parse(m.createdAt), lng)}
          </Text>
        </Stack>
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

      {error && (
        <Alert color="red" role="alert" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {mine && (
        <div className={classes.copy} data-purpose={mine.purpose}>
          <div>
            <Text fw={600} size="sm">
              {t(`cts.received.${mine.purpose}`)}
            </Text>
            {mine.doneAt && (
              <Text size="xs" c="dimmed">
                {t('cts.received.doneOn', { date: formatDate(mine.doneAt, lng) })}
              </Text>
            )}
          </div>
          {mine.purpose === 'action' && !mine.doneAt && (
            <Button size="xs" leftSection={<IconCheck size={15} />} onClick={() => void markDone()} loading={finishing}>
              {t('cts.received.markDone')}
            </Button>
          )}
        </div>
      )}

      {pending && approval.data && (
        <DecisionPanel
          key={pending.stepId}
          bare
          taskId={m.id}
          step={pending}
          stage={approval.data.instance.stages.find((s) => s.key === pending.stageKey)}
          onBehalfOfName={pending.onBehalfOf ? nameOf(pending.onBehalfOf) : null}
          requesterId={m.author.userId}
          onDone={refresh}
        />
      )}

      <dl className={classes.facts}>
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>
              <bdi>{v}</bdi>
            </dd>
          </div>
        ))}
      </dl>

      {m.currentVersion ? (
        <div className={classes.preview}>
          <MemoPreview id={m.id} stamp={previewStamp(m, approval.data?.decisions.length)} fit="width" />
        </div>
      ) : (
        <Text size="sm" c="dimmed">
          {t('cts.pane.noFile')}
        </Text>
      )}

      <Button component={Link} to={memoPath(m.id)} variant="default" leftSection={<IconArrowsMaximize size={16} />}>
        {t('cts.pane.openFull')}
      </Button>
    </Stack>
  );
}
