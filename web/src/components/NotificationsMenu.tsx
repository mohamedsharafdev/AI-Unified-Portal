import { ActionIcon, Box, Button, Indicator, Popover, ScrollArea, SegmentedControl, Text, Tooltip, UnstyledButton } from '@mantine/core';
import {
  IconArrowBackUp,
  IconBell,
  IconChecks,
  IconCircleCheck,
  IconCircleX,
  IconClipboardList,
  IconEye,
  IconHourglass,
  IconRocket,
} from '@tabler/icons-react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { ApprovalView, InboxItem, Page, TaskView } from '../api/types';
import { formatNumber, formatRelative } from '../app/format';
import { useSession } from '../app/session';
import { useCtsSummaries } from '../features/inbox/CtsDirectionChips';
import { useStudioMaker, useStudioWork } from '../features/inbox/StudioFigures';
import { changeRef } from '../studio/api';
import classes from './NotificationsMenu.module.css';
import { useUserNames } from './useUserNames';

type Kind = 'decide' | 'assigned' | 'returned' | 'approved' | 'rejected' | 'finished' | 'review' | 'published' | 'sentBack';

interface Note {
  key: string;
  kind: Kind;
  /** Where the note opens: a request, or a Studio change. */
  href: string;
  /** Studio notes are listed apart, under their own heading. */
  studio?: boolean;
  number: string;
  title: string;
  who: string | null;
  at: string;
}

const seenKey = (userId: string) => `masar.notifications.seen.${userId}`;
const DAY = 86_400_000;

/**
 * The bell: what happened that concerns you, newest first. Built from the same unified
 * task model as the inbox (decisions waiting for you, work assigned to you, your requests
 * that finished), so every module that plugs into the inbox shows up here too.
 * "Read" is remembered on this device.
 */
export function NotificationsMenu() {
  const { t } = useTranslation();
  const { api, me, language } = useSession();
  const navigate = useNavigate();
  const [opened, setOpened] = useState(false);
  const [show, setShow] = useState<'all' | 'action'>('all');
  const [seen, setSeen] = useState(() => localStorage.getItem(seenKey(me.id)) ?? '');
  const [now] = useState(() => Date.now());

  const approvals = useQuery({
    queryKey: ['tasks', 'inbox', 'bell'],
    queryFn: () => api.get<InboxItem[]>('/workflows/inbox', { limit: 20 }),
    refetchInterval: 60_000,
  });
  const todo = useQuery({
    queryKey: ['tasks', 'list', 'todo', 'bell'],
    queryFn: () => api.get<Page<TaskView>>('/tasks/todo', { limit: 10 }),
    refetchInterval: 60_000,
  });
  const done = useQuery({
    queryKey: ['tasks', 'list', 'completed', 'bell'],
    queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'completed', limit: 10 }),
    refetchInterval: 120_000,
  });
  // How each finished request ended, so the note says approved or rejected, not just finished.
  const outcomes = useQueries({
    queries: (done.data?.items ?? []).map((r) => ({
      queryKey: ['tasks', 'approval', r.id],
      queryFn: () => api.get<ApprovalView>(`/workflows/${r.id}`).catch(() => null),
      staleTime: 60_000,
    })),
  });
  const endedAs = outcomes.map((o) => o.data?.instance.state ?? null).join(',');
  // Your requests sent back to you for changes.
  const returnedIds = useQuery({ queryKey: ['tasks', 'returned'], queryFn: () => api.get<string[]>('/workflows/returned-to-me'), refetchInterval: 120_000 });
  const mineOpen = useQuery({
    queryKey: ['tasks', 'mine', 'home'],
    queryFn: () => api.get<Page<TaskView>>('/tasks/mine', { filter: 'open', limit: 50 }),
    enabled: !!returnedIds.data?.length,
  });

  // Studio: changes waiting for your review (publishers), and what became of the changes you sent.
  const maker = useStudioMaker();
  const studio = useStudioWork(maker.me, maker.maker, now);

  // Something new waiting for you: the inbox on screen shows it at once, not at its next refresh.
  const qc = useQueryClient();
  const waitingIds = [...(approvals.data ?? []).map((i) => i.stepId), ...(todo.data?.items ?? []).map((i) => i.id)].sort().join(',');
  const loaded = approvals.isSuccess && todo.isSuccess;
  const lastWaiting = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || waitingIds === lastWaiting.current) return;
    const first = lastWaiting.current === null;
    lastWaiting.current = waitingIds;
    if (first) return;
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'tasks' && q.queryKey[q.queryKey.length - 1] !== 'bell' });
  }, [loaded, waitingIds, qc]);

  // Memos read by their official number (as in the inbox), or Draft before they have one.
  const ctsIds = [
    ...(approvals.data ?? []).map((i) => ({ id: i.taskId, c: i.sysClassName })),
    ...(todo.data?.items ?? []).map((i) => ({ id: i.id, c: i.sysClassName })),
    ...(done.data?.items ?? []).map((i) => ({ id: i.id, c: i.sysClassName })),
    ...(mineOpen.data?.items ?? []).map((i) => ({ id: i.id, c: i.sysClassName })),
  ]
    .filter((x) => x.c.startsWith('cts_'))
    .map((x) => x.id);
  const cts = useCtsSummaries(ctsIds);

  const notes = useMemo<Note[]>(() => {
    const numberOf = (id: string, number: string | null) => {
      const c = cts[id];
      return c ? (c.referenceNo ?? t('cts.state.draft')) : (number ?? '');
    };
    const cutoff = new Date(now - 14 * DAY).toISOString();
    const a: Note[] = (approvals.data ?? []).map((i) => ({
      key: `a:${i.stepId}`,
      kind: 'decide',
      href: `/requests/${i.taskId}`,
      number: numberOf(i.taskId, i.number),
      title: i.shortDescription,
      who: i.requestedBy,
      at: i.openedAt,
    }));
    const b: Note[] = (todo.data?.items ?? []).map((i) => ({
      key: `t:${i.id}`,
      kind: 'assigned',
      href: `/requests/${i.id}`,
      number: numberOf(i.id, i.number),
      title: i.shortDescription,
      who: i.openedBy,
      at: i.updatedAt,
    }));
    const ended = endedAs.split(',');
    const c: Note[] = (done.data?.items ?? [])
      .map((i, at) => ({ i, state: ended[at] }))
      .filter(({ i }) => (i.closedAt ?? i.updatedAt) > cutoff)
      .map(({ i, state }) => ({
        key: `d:${i.id}`,
        kind: state === 'rejected' ? 'rejected' : state === 'approved' ? 'approved' : 'finished',
        href: `/requests/${i.id}`,
        number: numberOf(i.id, i.number),
        title: i.shortDescription,
        who: null,
        at: i.closedAt ?? i.updatedAt,
      }));
    const back = new Set(returnedIds.data ?? []);
    const r: Note[] = (mineOpen.data?.items ?? [])
      .filter((i) => back.has(i.id))
      .map((i) => ({
        key: `r:${i.id}:${i.updatedAt}`,
        kind: 'returned',
        href: `/requests/${i.id}`,
        number: numberOf(i.id, i.number),
        title: i.shortDescription,
        who: null,
        at: i.updatedAt,
      }));
    const s: Note[] = [
      ...studio.toReview.map((ch) => ({
        key: `sr:${ch.id}:${ch.submittedAt}`,
        kind: 'review' as const,
        href: `/studio/changes/${ch.id}`,
        studio: true,
        number: changeRef(ch.id),
        title: ch.title,
        who: ch.createdBy,
        at: ch.submittedAt ?? ch.createdAt,
      })),
      ...[...studio.back, ...studio.publishedMine]
        .filter((ch) => (ch.reviewedAt ?? '') > cutoff)
        .map((ch) => ({
          key: `sd:${ch.id}:${ch.reviewedAt}`,
          kind: ch.status === 'published' ? ('published' as const) : ('sentBack' as const),
          href: `/studio/changes/${ch.id}`,
          studio: true,
          number: changeRef(ch.id),
          title: ch.status === 'published' || !ch.reviewComment ? ch.title : `“${ch.reviewComment}”`,
          who: ch.reviewedBy,
          at: ch.reviewedAt!,
        })),
    ];
    return [...a, ...b, ...r, ...c, ...s].sort((x, y) => y.at.localeCompare(x.at));
  }, [approvals.data, todo.data, done.data, endedAs, returnedIds.data, mineOpen.data, now, studio.toReview, studio.back, studio.publishedMine, cts, t]);

  const nameOf = useUserNames(notes.map((n) => n.who));
  const unread = notes.filter((n) => n.at > seen).length;
  // With no Inbox tab in the top bar, the bell carries how many wait for you (decisions and assigned work).
  const needsYou = (n: Note) => n.kind === 'decide' || n.kind === 'assigned' || n.kind === 'returned' || n.kind === 'review' || n.kind === 'sentBack';
  const waiting = notes.filter(needsYou).length;
  // The number on the bell: what waits for you, else what is new; in red, at least readable at a glance.
  const count = waiting || unread;
  const shown = show === 'action' ? notes.filter(needsYou) : notes;
  const today = new Date(now).toDateString();
  const requests = shown.filter((n) => !n.studio);
  const groups: { label: string; items: Note[] }[] = [
    { label: t('notifications.studio'), items: shown.filter((n) => n.studio) },
    { label: t('notifications.today'), items: requests.filter((n) => new Date(n.at).toDateString() === today) },
    { label: t('notifications.earlier'), items: requests.filter((n) => new Date(n.at).toDateString() !== today) },
  ].filter((g) => g.items.length);

  const markAll = () => {
    const now = new Date().toISOString();
    localStorage.setItem(seenKey(me.id), now);
    setSeen(now);
  };
  const open = (n: Note) => {
    setOpened(false);
    navigate(n.href);
  };

  const icon = (k: Kind) =>
    k === 'decide' ? (
      <IconHourglass size={17} stroke={1.8} />
    ) : k === 'assigned' ? (
      <IconClipboardList size={17} stroke={1.8} />
    ) : k === 'returned' || k === 'sentBack' ? (
      <IconArrowBackUp size={17} stroke={1.8} />
    ) : k === 'review' ? (
      <IconEye size={17} stroke={1.8} />
    ) : k === 'published' ? (
      <IconRocket size={17} stroke={1.8} />
    ) : k === 'rejected' ? (
      <IconCircleX size={17} stroke={1.8} />
    ) : (
      <IconCircleCheck size={17} stroke={1.8} />
    );

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-end"
      width={400}
      shadow="lg"
      radius="md"
      withArrow
      arrowPosition="center"
      offset={10}
      trapFocus={false}
    >
      <Popover.Target>
        <Tooltip label={t('notifications.title')} disabled={opened}>
          <Indicator
            disabled={!count}
            label={count > 99 ? `${formatNumber(99, language)}+` : formatNumber(count, language)}
            color="red.7"
            size={20}
            offset={5}
            withBorder
            processing={false}
            className={classes.badge}
          >
            <ActionIcon
              variant="subtle"
              color="gray"
              size={40}
              radius="md"
              onClick={() => setOpened((o) => !o)}
              aria-label={[
                unread ? t('notifications.titleUnread', { n: unread }) : t('notifications.title'),
                waiting ? t('nav.waitingCount', { n: waiting }) : '',
              ]
                .filter(Boolean)
                .join(', ')}
              aria-expanded={opened}
              className={classes.bell}
              data-open={opened || undefined}
            >
              <IconBell size={24} stroke={1.6} />
            </ActionIcon>
          </Indicator>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown p={0} className={classes.panel}>
        <div className={classes.head}>
          <Text fw={600} size="lg" style={{ flex: 1 }}>
            {t('notifications.title')}
          </Text>
          {unread > 0 && (
            <Button variant="subtle" size="compact-sm" leftSection={<IconChecks size={16} />} onClick={markAll}>
              {t('notifications.markAll')}
            </Button>
          )}
        </div>
        <Box px="md" pb="sm">
          <SegmentedControl
            size="xs"
            fullWidth
            value={show}
            onChange={(v) => setShow(v as 'all' | 'action')}
            data={[
              { value: 'all', label: t('notifications.all') },
              { value: 'action', label: t('notifications.needsAction') },
            ]}
          />
        </Box>
        <ScrollArea.Autosize mah={440} type="auto">
          {!groups.length && (
            <Box px="md" py="xl" ta="center">
              <IconBell size={28} stroke={1.4} className={classes.emptyIcon} />
              <Text c="dimmed" size="sm" mt={6}>
                {t('notifications.empty')}
              </Text>
            </Box>
          )}
          {groups.map((g) => (
            <div key={g.label}>
              <Text className={classes.group}>{g.label}</Text>
              {g.items.map((n) => (
                <UnstyledButton key={n.key} className={classes.item} data-unread={n.at > seen || undefined} onClick={() => open(n)}>
                  <span className={classes.icon} data-kind={n.kind}>
                    {icon(n.kind)}
                  </span>
                  <span className={classes.body}>
                    <Text size="sm" lh={1.45}>
                      {t(`notifications.${n.kind}`, { who: n.who ? nameOf(n.who) : '' })}{' '}
                      <span className={classes.ref} data-ltr-number>
                        {n.number}
                      </span>
                    </Text>
                    <Text size="xs" c="dimmed" lineClamp={1}>
                      <bdi>{n.title}</bdi>
                    </Text>
                  </span>
                  <Text size="xs" c="dimmed" className={classes.time}>
                    {formatRelative(n.at, language, now)}
                  </Text>
                </UnstyledButton>
              ))}
            </div>
          ))}
        </ScrollArea.Autosize>
        <div className={classes.foot}>
          <Button component={Link} to="/tasks/inbox" variant="subtle" size="compact-sm" onClick={() => setOpened(false)}>
            {t('notifications.openInbox')}
          </Button>
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}
