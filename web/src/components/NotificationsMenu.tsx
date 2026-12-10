import { ActionIcon, Box, Button, Indicator, Popover, ScrollArea, SegmentedControl, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconBell, IconChecks, IconCircleCheck, IconClipboardList, IconHourglass } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { InboxItem, Page, TaskView } from '../api/types';
import { formatNumber, formatRelative } from '../app/format';
import { useSession } from '../app/session';
import classes from './NotificationsMenu.module.css';
import { useUserNames } from './useUserNames';

type Kind = 'decide' | 'assigned' | 'finished';

interface Note {
  key: string;
  kind: Kind;
  taskId: string;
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

  const notes = useMemo<Note[]>(() => {
    const cutoff = new Date(now - 14 * DAY).toISOString();
    const a: Note[] = (approvals.data ?? []).map((i) => ({
      key: `a:${i.stepId}`,
      kind: 'decide',
      taskId: i.taskId,
      number: i.number ?? '',
      title: i.shortDescription,
      who: i.requestedBy,
      at: i.openedAt,
    }));
    const b: Note[] = (todo.data?.items ?? []).map((i) => ({
      key: `t:${i.id}`,
      kind: 'assigned',
      taskId: i.id,
      number: i.number ?? '',
      title: i.shortDescription,
      who: i.openedBy,
      at: i.updatedAt,
    }));
    const c: Note[] = (done.data?.items ?? [])
      .filter((i) => (i.closedAt ?? i.updatedAt) > cutoff)
      .map((i) => ({
        key: `d:${i.id}`,
        kind: 'finished',
        taskId: i.id,
        number: i.number ?? '',
        title: i.shortDescription,
        who: null,
        at: i.closedAt ?? i.updatedAt,
      }));
    return [...a, ...b, ...c].sort((x, y) => y.at.localeCompare(x.at));
  }, [approvals.data, todo.data, done.data, now]);

  const nameOf = useUserNames(notes.map((n) => n.who));
  const unread = notes.filter((n) => n.at > seen).length;
  // With no Inbox tab in the top bar, the bell carries how many wait for you (decisions and assigned work).
  const waiting = notes.filter((n) => n.kind !== 'finished').length;
  const shown = show === 'action' ? notes.filter((n) => n.kind !== 'finished') : notes;
  const today = new Date(now).toDateString();
  const groups: { label: string; items: Note[] }[] = [
    { label: t('notifications.today'), items: shown.filter((n) => new Date(n.at).toDateString() === today) },
    { label: t('notifications.earlier'), items: shown.filter((n) => new Date(n.at).toDateString() !== today) },
  ].filter((g) => g.items.length);

  const markAll = () => {
    const now = new Date().toISOString();
    localStorage.setItem(seenKey(me.id), now);
    setSeen(now);
  };
  const open = (n: Note) => {
    setOpened(false);
    navigate(`/requests/${n.taskId}`);
  };

  const icon = (k: Kind) =>
    k === 'decide' ? (
      <IconHourglass size={17} stroke={1.8} />
    ) : k === 'assigned' ? (
      <IconClipboardList size={17} stroke={1.8} />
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
            disabled={!waiting && !unread}
            label={waiting ? formatNumber(waiting, language) : undefined}
            color={waiting ? 'red.7' : 'gold.4'}
            size={waiting ? 18 : 9}
            offset={waiting ? 6 : 9}
            withBorder
            processing={false}
            className={classes.badge}
          >
            <ActionIcon
              variant="subtle"
              color="gray"
              size={38}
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
              <IconBell size={21} stroke={1.6} />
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
