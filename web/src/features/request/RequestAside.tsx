import { Card, Group, Text, Title } from '@mantine/core';
import { IconCheck, IconClock, IconCornerUpLeft, IconFileText, IconPaperclip, IconUserShare, IconX } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalView, AttachmentView, DirectoryUser } from '../../api/types';
import { formatDate, formatDateTime } from '../../app/format';
import { waited } from '../inbox/quick';
import { PersonAvatar } from '../../components/PersonAvatar';
import classes from './RequestAside.module.css';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

/** Who asked, and the two facts an approver looks for first. */
export function RequesterCard({
  userId,
  user,
  name,
  service,
  submittedAt,
}: {
  userId: string;
  user?: DirectoryUser;
  name: string;
  service?: string;
  submittedAt: string;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Card className={classes.card} padding={0} component="section" aria-label={t('request.requester')}>
      <Group gap="md" wrap="nowrap" className={classes.who}>
        <PersonAvatar userId={userId} radius="md" size={48} color="brand" variant="light" name={name} aria-hidden>
          {initials(name)}
        </PersonAvatar>
        <div className={classes.whoText}>
          <Text fw={600} truncate>
            <bdi>{name}</bdi>
          </Text>
          {user?.email && (
            <Text size="sm" c="var(--app-text-muted)" truncate dir="ltr" className={classes.email}>
              {user.email}
            </Text>
          )}
        </div>
      </Group>
      <dl className={classes.facts}>
        {service && (
          <div>
            <dt>{t('request.service')}</dt>
            <dd>
              <bdi>{service}</bdi>
            </dd>
          </div>
        )}
        <div>
          <dt>{t('request.submittedOn')}</dt>
          <dd>{formatDate(submittedAt, i18n.language)}</dd>
        </div>
      </dl>
    </Card>
  );
}

interface Event {
  at: string;
  icon: ReactNode;
  tone: 'wait' | 'done' | 'bad' | 'back' | 'plain';
  title: string;
  sub: string;
  comment?: string;
}

/** What happened to the request, newest first: decisions with their comments, files, submission. */
export function ActivityCard({
  approval,
  files,
  requester,
  submittedAt,
  waitingSince,
  nameOf,
}: {
  approval: ApprovalView | null | undefined;
  files: AttachmentView[];
  requester: string;
  submittedAt: string;
  /** When the step waiting for this user opened, if one does. */
  waitingSince: string | null;
  nameOf: (id: string | null | undefined) => string;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const [now] = useState(() => Date.now());
  const ago = (at: string) => waited(now - Date.parse(at), lng);
  const stageOf = (actor: string) => {
    const step = [...(approval?.steps ?? [])].reverse().find((s) => s.approvers.some((a) => a.user_id === actor));
    const stage = approval?.instance.stages.find((s) => s.key === step?.stage_key);
    return stage ? (lng === 'ar' && stage.nameAr) || stage.name : '';
  };
  const look: Record<string, Pick<Event, 'icon' | 'tone'>> = {
    approve: { icon: <IconCheck size={14} stroke={2.5} />, tone: 'done' },
    reject: { icon: <IconX size={14} stroke={2.5} />, tone: 'bad' },
    return: { icon: <IconCornerUpLeft size={14} />, tone: 'back' },
    reassign: { icon: <IconUserShare size={14} />, tone: 'plain' },
  };
  const events: Event[] = [
    ...(approval?.decisions ?? []).map((d) => ({
      at: d.decided_at,
      ...(look[d.decision] ?? look.reassign!),
      title: t(`request.activity.${d.decision}`, {
        name: nameOf(d.actor_id).split(' ')[0],
        defaultValue: `${nameOf(d.actor_id)} · ${d.decision}`,
      }),
      sub: d.on_behalf_of ? t('request.activity.for', { name: nameOf(d.on_behalf_of) }) : stageOf(d.actor_id),
      comment: d.comment || undefined,
    })),
    ...files.map((f) => ({
      at: f.createdAt,
      icon: <IconPaperclip size={14} />,
      tone: 'plain' as const,
      title: t('request.activity.file', { name: f.fileName }),
      sub: '',
    })),
    {
      at: submittedAt,
      icon: <IconFileText size={14} />,
      tone: 'plain' as const,
      title: t('request.activity.submitted'),
      sub: nameOf(requester),
    },
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (waitingSince)
    events.unshift({
      at: waitingSince,
      icon: <IconClock size={14} />,
      tone: 'wait',
      title: t('request.activity.waitingForYou'),
      sub: t('request.activity.since', { time: ago(waitingSince) }),
    });

  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby="activity-title">
      <Group justify="space-between" className={classes.head}>
        <Title order={2} size="h5" id="activity-title">
          {t('request.activity.title')}
        </Title>
        <Text size="sm" c="var(--app-text-muted)">
          {t('request.activity.count', { count: events.length })}
        </Text>
      </Group>
      <ol className={classes.events}>
        {events.map((e, i) => (
          <li key={`${e.at}-${i}`} className={classes.event} data-tone={e.tone}>
            <span className={classes.icon} aria-hidden>
              {e.icon}
            </span>
            <div className={classes.eventText}>
              <Text fw={600} size="sm">
                <bdi>{e.title}</bdi>
              </Text>
              {e.sub && (
                <Text size="xs" c="var(--app-text-muted)">
                  <bdi>{e.sub}</bdi>
                </Text>
              )}
              {/* Date and time of the action, with how long ago it was. */}
              <Text size="xs" c="var(--app-text-muted)" className={classes.when}>
                <time dateTime={e.at}>{formatDateTime(e.at, lng)}</time> · {ago(e.at)}
              </Text>
              {e.comment && (
                <Text size="sm" className={classes.comment}>
                  <bdi>{e.comment}</bdi>
                </Text>
              )}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** The approval path down the side panel, between who asked and what happened. */
export function ApprovalCard({ approval, children }: { approval?: ApprovalView | null; children: ReactNode }) {
  const { t } = useTranslation();
  const stages = approval?.instance.stages ?? [];
  const done = stages.filter((st) => approval!.steps.some((s) => s.stage_key === st.key && s.state === 'approved')).length;
  return (
    <Card className={classes.card} padding={0} component="section" aria-labelledby="path-title">
      <Group justify="space-between" className={classes.head}>
        <Title order={2} size="h5" id="path-title">
          {t('request.approvalPath')}
        </Title>
        {stages.length > 0 && (
          <Text size="sm" c="var(--app-text-muted)">
            {t('request.pathDone', { done, total: stages.length })}
          </Text>
        )}
      </Group>
      <div className={classes.pathBody}>{children}</div>
    </Card>
  );
}
