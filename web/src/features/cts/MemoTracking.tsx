import { Badge, Modal, Table, Text, UnstyledButton } from '@mantine/core';
import { IconCheck, IconClock, IconCornerUpLeft, IconEye, IconMail, IconX } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../app/format';
import { PersonAvatar } from '../../components/PersonAvatar';
import classes from './MemoTracking.module.css';
import type { MemoHistory, MemoView } from './types';

/** A word shown on its own (a card's state, a record line) starts with a capital. */
const upFirst = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

type Tone = 'done' | 'now' | 'next' | 'bad' | 'info';

/** One person's card: what they did, and the full record behind it (shown on a click). */
interface Person {
  key: string;
  userId?: string | null;
  name: string;
  role: string;
  tone: Tone;
  status: string;
  when?: string | null;
  note?: string | null;
  /** Why it reached them: for approval, for signature, for information (CC)... */
  tag?: string;
  /** The full record, line by line, shown when the card is opened. */
  details?: { label: string; value: string }[];
}

interface Level {
  key: string;
  label: string;
  people: Person[];
}

/**
 * The memo's journey, over the page: a tree from its author through every round of its workflow
 * (each stage with its approvers, and the people in CC beside them, for information only), then
 * every other action kept on its record (sent, signed, copies, questions, reminders, parts
 * completed) and the copies delivered. Each person is a card; a click shows the whole record.
 */
export function MemoTracking({
  opened,
  onClose,
  memo: m,
  history: h,
  nameOf,
  planned = [],
}: {
  /** Before sending: the chosen workflow as it will run, drawn in full (grey: not started). */
  planned?: { key: string; label: string; who?: string }[];
  opened: boolean;
  onClose: () => void;
  memo: MemoView;
  history: MemoHistory | undefined;
  nameOf: (id: string | null | undefined) => string;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const [shown, setShown] = useState<Person | null>(null);
  const at = (iso: string | null | undefined) => (iso ? formatDateTime(iso, lng) : null);
  const from = (lng === 'ar' && m.from.nameAr) || m.from.name || '';
  const authorName = m.author.name || nameOf(m.author.userId);
  const openedBy = (userId: string | null | undefined, taskId?: string) =>
    h?.opened
      .filter((o) => o.userId === userId && (!taskId || o.taskId === taskId))
      .map((o) => o.at)
      .sort()[0] ?? null;
  const line = (label: string, value: string | null | undefined) => (value ? [{ label: t(`cts.tracking.details.${label}`), value }] : []);
  const stageName = (key: string) => {
    const s = h?.stages.find((x) => x.key === key);
    return (s && ((lng === 'ar' && s.nameAr) || s.name)) || key;
  };

  const author: Person = {
    key: 'author',
    userId: m.author.userId,
    name: authorName,
    role: from,
    tone: m.state === 'draft' || m.ctsState === 'returned' ? 'now' : 'done',
    status: m.state === 'draft' ? t('cts.tracking.writing') : m.ctsState === 'returned' ? t('cts.tracking.revising') : t('cts.tracking.wrote'),
    when: at(m.createdAt),
    details: [...line('role', from), ...line('created', at(m.createdAt)), ...line('reference', m.referenceNo)],
  };

  // People in CC follow every stage, for information only: nothing is asked of them.
  const ccUsers = m.recipients.filter((r) => r.kind === 'cc' && r.userId);
  const ccCards = (stage: string): Person[] =>
    ccUsers.map((r) => {
      const seen = openedBy(r.userId, m.id);
      return {
        key: `cc-${stage}-${r.userId}`,
        userId: r.userId,
        name: (lng === 'ar' && r.nameAr) || r.name || nameOf(r.userId),
        role: t('cts.tracking.ccHint'),
        tone: 'info',
        tag: t('cts.kind.cc'),
        status: seen ? t('cts.tracking.read') : t('cts.tracking.unread'),
        when: at(seen),
        details: [...line('purpose', t('cts.route.purpose.info')), ...line('opened', at(seen) ?? t('cts.tracking.unread'))],
      };
    });

  // Every round of the workflow, stage by stage (a memo returned and sent again has a second round).
  const steps = h?.steps ?? [];
  const rounds = [...new Set(steps.map((s) => s.round))].sort((a, b) => a - b);
  const stageLevels: Level[] = rounds.flatMap((round) =>
    steps
      .filter((s) => s.round === round)
      .map((s) => {
        const name = stageName(s.stageKey);
        const people: Person[] = s.approvers.map((a) => {
          const d = [...(h?.decisions ?? [])].reverse().find((x) => x.stepId === s.id && (x.actorId === a.userId || x.onBehalfOf === a.userId));
          const tone: Tone = d
            ? d.decision === 'approve'
              ? 'done'
              : d.decision === 'reject' || d.decision === 'return'
                ? 'bad'
                : 'info'
            : s.state === 'open'
              ? 'now'
              : 'next';
          const seen = openedBy(a.userId, m.id);
          const forOther = d && d.actorId !== a.userId ? nameOf(d.actorId) : null;
          return {
            key: `${s.id}-${a.userId}`,
            userId: a.userId,
            name: nameOf(a.userId),
            role: name,
            tone,
            tag: t('cts.tracking.forApproval'),
            status: d
              ? d.decision === 'return'
                ? t('cts.tracking.returnedTo', { name: authorName })
                : upFirst(t(`approval.decision.${d.decision}`))
              : s.state === 'open'
                ? t('cts.tracking.waiting')
                : t('cts.tracking.notYet'),
            when: at(d?.at),
            note: d?.comment || null,
            details: [
              ...line('stage', rounds.length > 1 ? `${name} · ${t('cts.tracking.round', { n: round })}` : name),
              ...line('purpose', t('cts.tracking.forApproval')),
              ...line('received', at(a.openedAt ?? s.openedAt)),
              ...line('opened', at(seen) ?? t('cts.tracking.unread')),
              ...line('decision', d ? upFirst(t(`approval.decision.${d.decision}`)) : null),
              ...line('decidedAt', at(d?.at)),
              ...line('by', d ? (forOther ? t('cts.tracking.details.onBehalf', { by: forOther, name: nameOf(a.userId) }) : nameOf(a.userId)) : null),
              ...line('comment', d?.comment),
            ],
          };
        });
        return {
          key: s.id,
          label: rounds.length > 1 ? `${name} · ${t('cts.tracking.round', { n: round })}` : name,
          people: [...people, ...ccCards(s.id)],
        };
      }),
  );
  // Stages not reached yet: who decides is known once the stage starts (a manager, a head, a group).
  const reached = new Set(steps.filter((s) => s.round === rounds.at(-1)).map((s) => s.stageKey));
  const laterLevels: Level[] =
    steps.length && !['closed', 'cancelled', 'sent'].includes(m.ctsState)
      ? (h?.stages ?? [])
          .filter((st) => !reached.has(st.key))
          .map((st) => ({
            key: `later-${st.key}`,
            label: stageName(st.key),
            people: [
              { key: `later-${st.key}`, name: stageName(st.key), role: t('cts.tracking.whoLater'), tone: 'next' as Tone, status: t('cts.tracking.notYet') },
            ],
          }))
      : [];

  // Everything else on the memo's record, in the order it happened.
  const purposeOf = new Map<string, string>();
  const journalLevels: Level[] = (h?.events ?? []).map((e) => {
    const by = nameOf(e.actorId);
    const kind = t(`cts.journal.kind.${e.kind}`);
    const who = e.kind === 'sign' || e.kind === 'complete' ? [e.actorId] : e.people;
    if (e.kind === 'transfer') e.people.forEach((u) => purposeOf.set(u, e.purpose ?? 'action'));
    const tag =
      e.kind === 'transfer'
        ? t(`cts.route.purpose.${e.purpose ?? 'action'}`)
        : e.kind === 'copy'
          ? t('cts.route.purpose.info')
          : e.kind === 'consult'
            ? t('cts.journal.kind.consult')
            : undefined;
    return {
      key: e.id,
      label: e.stageKey ? `${kind} · ${stageName(e.stageKey)}` : kind,
      people: who.map((u) => {
        const seen = openedBy(u, m.id);
        return {
          key: `${e.id}-${u}`,
          userId: u,
          name: nameOf(u),
          role: e.kind === 'sign' || e.kind === 'complete' ? kind : t('cts.journal.by', { name: by }),
          tone: (e.kind === 'sign' || e.kind === 'complete' ? 'done' : 'info') as Tone,
          tag,
          status:
            e.kind === 'sign'
              ? t('cts.workflow.signed')
              : e.kind === 'complete'
                ? t('cts.more.completed')
                : seen
                  ? t('cts.tracking.read')
                  : t('cts.tracking.unread'),
          when: at(e.at),
          note: e.note || null,
          details: [
            ...line('action', kind),
            ...line('purpose', tag),
            ...line('by', by),
            ...line('at', at(e.at)),
            ...(e.kind === 'sign' || e.kind === 'complete' ? [] : line('opened', at(seen) ?? t('cts.tracking.unread'))),
            ...line('comment', e.note),
          ],
        };
      }),
    };
  });

  // The copies delivered once it is sent: each person, why it reached them, opened and done.
  const deliveries = h?.deliveries ?? [];
  const deliveryLevel: Level[] = deliveries.length
    ? [
        {
          key: 'delivery',
          label: t('cts.track.delivery'),
          people: deliveries.map((d) => {
            const purpose = d.purpose === 'info' ? 'info' : (purposeOf.get(d.userId ?? '') ?? 'action');
            const seen = d.readAt ?? openedBy(d.userId, d.id);
            const done = d.doneAt;
            return {
              key: d.id,
              userId: d.userId,
              name: nameOf(d.userId),
              role: t(`cts.route.purpose.${purpose}`),
              tone: (done || (purpose === 'info' && seen) ? 'done' : seen ? 'info' : 'now') as Tone,
              tag: t(`cts.route.purpose.${purpose}`),
              status: done ? t('cts.tracking.done') : seen ? t('cts.tracking.read') : t('cts.tracking.unread'),
              when: at(done ?? seen ?? d.at),
              details: [
                ...line('purpose', t(`cts.route.purpose.${purpose}`)),
                ...line('received', at(d.at)),
                ...line('opened', at(seen) ?? t('cts.tracking.unread')),
                ...line('doneAt', at(done)),
                ...line(
                  'by',
                  done && d.doneBy && d.doneBy !== d.userId ? t('cts.tracking.details.onBehalf', { by: nameOf(d.doneBy), name: nameOf(d.userId) }) : null,
                ),
              ],
            };
          }),
        },
      ]
    : [];

  const levels: Level[] = [
    { key: 'start', label: t('cts.tracking.start'), people: [author] },
    ...stageLevels,
    ...laterLevels,
    ...(m.state === 'draft' && !steps.length
      ? planned.map((p) => ({
          key: p.key,
          label: p.label,
          people: [{ key: p.key, name: p.who || p.label, role: p.label, tone: 'next' as Tone, status: t('cts.tracking.planned') }],
        }))
      : []),
    ...journalLevels,
    ...deliveryLevel,
  ];
  const empty = levels.length === 1 && m.state === 'draft';
  // Every signature on the memo, in order: approvals (each round) and signing without a workflow.
  const signatures = [
    ...(h?.decisions ?? [])
      .filter((d) => d.decision === 'approve')
      .map((d) => {
        const step = steps.find((s) => s.id === d.stepId);
        const name = step ? stageName(step.stageKey) : '';
        return {
          key: `d-${d.stepId}-${d.actorId}-${d.at}`,
          by: nameOf(d.actorId),
          onBehalf: d.onBehalfOf && d.onBehalfOf !== d.actorId ? nameOf(d.onBehalfOf) : null,
          stage: step && rounds.length > 1 ? `${name} · ${t('cts.tracking.round', { n: step.round })}` : name,
          rawAt: d.at,
          at: at(d.at) ?? '',
          comment: d.comment,
        };
      }),
    ...(h?.events ?? [])
      .filter((e) => e.kind === 'sign')
      .map((e) => ({
        key: `e-${e.id}`,
        by: nameOf(e.actorId),
        onBehalf: null,
        stage: t('cts.journal.kind.sign'),
        rawAt: e.at,
        at: at(e.at) ?? '',
        comment: e.note,
      })),
  ].sort((a, b) => a.rawAt.localeCompare(b.rawAt));

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="min(1120px, 96vw)"
      centered
      radius="lg"
      closeButtonProps={{ 'aria-label': t('app.close') }}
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
        {levels.map((l) => (
          <li key={l.key} className={classes.level}>
            <span className={classes.levelLabel}>{l.label}</span>
            <div className={classes.row}>
              {l.people.map((p) => (
                <Card
                  key={p.key}
                  p={p}
                  icon={l.key === 'start' ? <IconMail size={14} /> : undefined}
                  onOpen={p.details?.length ? () => setShown(p) : undefined}
                />
              ))}
            </div>
          </li>
        ))}
        {empty && (
          <li className={classes.level}>
            <Text size="sm" c="var(--app-text-muted)" ta="center" className={classes.hint}>
              {t('cts.track.afterSend')}
            </Text>
          </li>
        )}
      </ol>
      {signatures.length > 0 && (
        <section className={classes.signatures} aria-labelledby="memo-signatures">
          <Text id="memo-signatures" fw={700} mb="xs">
            {t('cts.tracking.signatures.title')}
          </Text>
          <Table.ScrollContainer minWidth={560} type="native" tabIndex={0} aria-labelledby="memo-signatures">
            <Table verticalSpacing={6} fz="sm" withRowBorders>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>#</Table.Th>
                  <Table.Th>{t('cts.tracking.signatures.by')}</Table.Th>
                  <Table.Th>{t('cts.tracking.signatures.onBehalf')}</Table.Th>
                  <Table.Th>{t('cts.tracking.signatures.stage')}</Table.Th>
                  <Table.Th>{t('cts.tracking.signatures.at')}</Table.Th>
                  <Table.Th>{t('cts.tracking.details.comment')}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {signatures.map((x, i) => (
                  <Table.Tr key={x.key}>
                    <Table.Td>{i + 1}</Table.Td>
                    <Table.Td>
                      <bdi>{x.by}</bdi>
                    </Table.Td>
                    <Table.Td>{x.onBehalf ? <bdi>{x.onBehalf}</bdi> : '—'}</Table.Td>
                    <Table.Td>{x.stage}</Table.Td>
                    <Table.Td>
                      <span data-ltr-number>{x.at}</span>
                    </Table.Td>
                    <Table.Td>{x.comment ? <bdi>{x.comment}</bdi> : '—'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </section>
      )}
      <Modal
        opened={!!shown}
        onClose={() => setShown(null)}
        centered
        radius="lg"
        closeButtonProps={{ 'aria-label': t('app.close') }}
        title={shown ? <bdi>{shown.name}</bdi> : null}
        size="md"
      >
        {shown && (
          <dl className={classes.details}>
            {shown.details?.map((d) => (
              <div key={d.label} className={classes.detailRow}>
                <dt>{d.label}</dt>
                <dd>
                  <bdi>{d.value}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Modal>
    </Modal>
  );
}

const icons: Record<Tone, ReactNode> = {
  done: <IconCheck size={14} stroke={2.5} />,
  now: <IconClock size={14} stroke={2.2} />,
  next: <IconClock size={14} stroke={2.2} />,
  bad: <IconCornerUpLeft size={14} stroke={2.2} />,
  info: <IconEye size={14} stroke={2.2} />,
};

function Card({ p, icon, onOpen }: { p: Person; icon?: ReactNode; onOpen?: () => void }) {
  const { t } = useTranslation();
  const body = (
    <>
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
          <Badge size="xs" variant="light" color={p.tone === 'info' ? 'gray' : 'brand'} className={classes.tag}>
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
    </>
  );
  return onOpen ? (
    <UnstyledButton
      component="article"
      className={classes.card}
      data-tone={p.tone}
      data-clickable
      aria-current={p.tone === 'now' ? 'step' : undefined}
      role="button"
      tabIndex={0}
      title={t('cts.tracking.details.open', { name: p.name })}
      onClick={onOpen}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      {body}
    </UnstyledButton>
  ) : (
    <article className={classes.card} data-tone={p.tone} aria-current={p.tone === 'now' ? 'step' : undefined}>
      {body}
    </article>
  );
}
