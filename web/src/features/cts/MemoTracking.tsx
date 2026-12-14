import { Badge, Modal, Text } from '@mantine/core';
import { IconCheck, IconClock, IconCornerUpLeft, IconEye, IconMail, IconX } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { PersonAvatar } from '../../components/PersonAvatar';
import classes from './MemoTracking.module.css';
import type { MemoView } from './types';

type Tone = 'done' | 'now' | 'next' | 'bad' | 'info';

interface Person {
  key: string;
  userId?: string | null;
  name: string;
  role: string;
  tone: Tone;
  status: string;
  when?: string | null;
  note?: string | null;
  tag?: string;
}

/**
 * The memo's journey, over the page: a tree from its author, through each approval stage,
 * to everyone it was delivered to. Each person is a card with what they did and when.
 */
export function MemoTracking({
  opened,
  onClose,
  memo: m,
  approval,
  nameOf,
  extra = [],
  planned = [],
  plannedTo = '',
}: {
  /** Before sending: the chosen workflow as it will run, drawn in full (grey: not started). */
  planned?: { key: string; label: string; who?: string }[];
  /** Before sending: who it will be delivered to (recipient and copies). */
  plannedTo?: string;
  /** Actions taken outside an approval workflow (transfer, sign, copies), each as a level of the tree. */
  extra?: {
    key: string;
    label: string;
    afterStage?: string;
    people: { userId?: string; name: string; role: string; status: string; done: boolean; when: string }[];
  }[];
  opened: boolean;
  onClose: () => void;
  memo: MemoView;
  approval: ApprovalView | null | undefined;
  nameOf: (id: string | null | undefined) => string;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const at = (iso: string | null | undefined) => (iso ? formatDateTime(iso, lng) : null);
  const from = (lng === 'ar' && m.from.nameAr) || m.from.name || '';
  const sent = ['sent', 'closed'].includes(m.ctsState);

  const author: Person = {
    key: 'author',
    userId: m.author.userId,
    name: m.author.name || nameOf(m.author.userId),
    role: from,
    tone: m.state === 'draft' || m.ctsState === 'returned' ? 'now' : 'done',
    status: m.state === 'draft' ? t('cts.tracking.writing') : m.ctsState === 'returned' ? t('cts.tracking.revising') : t('cts.tracking.wrote'),
    when: at(m.createdAt),
  };

  // Each approval stage, in order, with its approvers as they stand (the latest round).
  const stages = (approval?.instance.stages ?? []).map((st) => {
    const step = [...(approval?.steps ?? [])].reverse().find((x) => x.stage_key === st.key);
    // Not reached yet: who decides is known once the stage starts (a manager, a head, a group).
    if (!step) {
      const role = (lng === 'ar' && st.nameAr) || st.name;
      const later: Person = { key: `${st.key}-later`, name: role, role: t('cts.tracking.whoLater'), tone: 'next', status: t('cts.tracking.notYet') };
      return { key: st.key, name: role, people: [later] };
    }
    const people: Person[] = step.approvers
      .map((a) => a.user_id)
      .map((uid) => {
        const d = [...(approval?.decisions ?? [])]
          .reverse()
          .find((x) => (x as { step_id?: string }).step_id === step.id && (x.actor_id === uid || x.on_behalf_of === uid));
        const tone: Tone = d
          ? d.decision === 'approve'
            ? 'done'
            : d.decision === 'reject' || d.decision === 'return'
              ? 'bad'
              : 'info'
          : step.state === 'open'
            ? 'now'
            : 'next';
        return {
          key: `${st.key}-${uid}`,
          userId: uid,
          name: nameOf(uid),
          role: (lng === 'ar' && st.nameAr) || st.name,
          tone,
          status: d
            ? d.decision === 'return'
              ? t('cts.tracking.returnedTo', { name: m.author.name || nameOf(m.author.userId) })
              : t(`approval.decision.${d.decision}`)
            : step.state === 'open'
              ? t('cts.tracking.waiting')
              : t('cts.tracking.notYet'),
          when: at(d?.decided_at),
          note: d?.comment || null,
        };
      });
    return { key: st.key, name: (lng === 'ar' && st.nameAr) || st.name, people };
  });

  const delivered: Person[] = m.recipients.map((r, i) => {
    const purpose = r.kind === 'cc' ? 'info' : 'action';
    const tone: Tone = r.doneAt ? 'done' : r.readAt ? (purpose === 'info' ? 'done' : 'now') : sent ? 'now' : 'next';
    return {
      key: `r-${i}`,
      userId: r.userId,
      name: (lng === 'ar' && r.nameAr) || r.name,
      role: t(`cts.inbox.${purpose}`),
      tag: r.kind === 'to' ? undefined : t(`cts.kind.${r.kind}`),
      tone,
      status: r.doneAt ? t('cts.tracking.done') : r.readAt ? t('cts.tracking.read') : sent ? t('cts.tracking.unread') : t('cts.tracking.onSend'),
      when: at(r.doneAt ?? r.readAt),
    };
  });

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="min(1120px, 96vw)"
      centered
      radius="lg"
      title={
        <div>
          <Text fw={700} size="lg">
            {t('cts.track.visual')}
          </Text>
          <Text size="sm" c="var(--app-text-muted)">
            {m.referenceNo && (
              <>
                <span data-ltr-number>{m.referenceNo}</span>
                {' · '}
              </>
            )}
            <bdi>{m.subject}</bdi>
          </Text>
        </div>
      }
      classNames={{ body: classes.body }}
    >
      <ol className={classes.tree}>
        <Level label={t('cts.tracking.start')}>
          <Card p={author} icon={<IconMail size={14} />} />
        </Level>
        {approval
          ? stages.flatMap((s) => [
              <Level key={s.key} label={s.name}>
                {s.people.map((p) => (
                  <Card key={p.key} p={p} />
                ))}
              </Level>,
              ...extra.filter((x) => x.afterStage === s.key).map((x) => <ExtraLevel key={x.key} x={x} at={at} />),
            ])
          : m.state === 'draft' && planned.length > 0
            ? planned.map((p) => (
                <Level key={p.key} label={p.label}>
                  <Card p={{ key: p.key, name: p.who || p.label, role: p.label, tone: 'next', status: t('cts.tracking.planned') }} />
                </Level>
              ))
            : m.state === 'draft' &&
              extra.length === 0 && (
                <li className={classes.level}>
                  <Text size="sm" c="var(--app-text-muted)" ta="center" className={classes.hint}>
                    {t('cts.track.afterSend')}
                  </Text>
                </li>
              )}
        {extra
          .filter((x) => !x.afterStage || !approval)
          .map((x) => (
            <ExtraLevel key={x.key} x={x} at={at} />
          ))}
        <Level label={t('cts.track.delivery')}>
          {delivered.length ? (
            delivered.map((p) => <Card key={p.key} p={p} />)
          ) : plannedTo ? (
            <Card p={{ key: 'planned-to', name: plannedTo, role: t('cts.track.delivery'), tone: 'next', status: t('cts.tracking.onSend') }} />
          ) : (
            <Text size="sm" c="var(--app-text-muted)">
              {t('cts.track.noRecipients')}
            </Text>
          )}
        </Level>
      </ol>
    </Modal>
  );
}

type Extra = NonNullable<Parameters<typeof MemoTracking>[0]['extra']>[number];

function ExtraLevel({ x, at }: { x: Extra; at: (iso: string) => string | null }) {
  return (
    <Level label={x.label}>
      {x.people.map((p, i) => (
        <Card
          key={i}
          p={{ key: `${x.key}-${i}`, userId: p.userId, name: p.name, role: p.role, tone: p.done ? 'done' : 'info', status: p.status, when: at(p.when) }}
        />
      ))}
    </Level>
  );
}

function Level({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li className={classes.level}>
      <span className={classes.levelLabel}>{label}</span>
      <div className={classes.row}>{children}</div>
    </li>
  );
}

const icons: Record<Tone, ReactNode> = {
  done: <IconCheck size={14} stroke={2.5} />,
  now: <IconClock size={14} stroke={2.2} />,
  next: <IconClock size={14} stroke={2.2} />,
  bad: <IconCornerUpLeft size={14} stroke={2.2} />,
  info: <IconEye size={14} stroke={2.2} />,
};

function Card({ p, icon }: { p: Person; icon?: ReactNode }) {
  return (
    <article className={classes.card} data-tone={p.tone} aria-current={p.tone === 'now' ? 'step' : undefined}>
      <div className={classes.who}>
        <PersonAvatar userId={p.userId} name={p.name} size={36} />
        <div className={classes.whoText}>
          <Text fw={600} size="sm" truncate="end">
            <bdi>{p.name}</bdi>
          </Text>
          <Text size="xs" c="var(--app-text-muted)" truncate="end">
            {p.role}
          </Text>
        </div>
        {p.tag && (
          <Badge size="xs" variant="light" color="gray" className={classes.tag}>
            {p.tag}
          </Badge>
        )}
      </div>
      <div className={classes.status}>
        <span className={classes.state}>
          {p.tone === 'bad' && p.status ? <IconX size={14} stroke={2.5} /> : (icon ?? icons[p.tone])}
          {p.status}
        </span>
        {p.when && <span className={classes.when}>{p.when}</span>}
      </div>
      {p.note && (
        <Text size="xs" className={classes.note}>
          «<bdi>{p.note}</bdi>»
        </Text>
      )}
    </article>
  );
}
