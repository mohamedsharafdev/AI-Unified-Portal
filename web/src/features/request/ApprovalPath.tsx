import { IconCheck, IconCornerUpLeft, IconMinus, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import { waited } from '../inbox/quick';
import classes from './ApprovalPath.module.css';

type Tone = 'done' | 'bad' | 'back' | 'now' | 'next' | 'off';

/**
 * The approval as a path: submitted, then each stage with who decided and when, the stage
 * waiting now (marked "You" when it waits for this user) and the ones still to come.
 * Across the card on wide screens, down it on a phone or in the side panel.
 */
export function ApprovalPath({
  approval,
  requester,
  submittedAt,
  nameOf,
  deadlines = {},
  vertical,
}: {
  approval: ApprovalView;
  requester: string;
  submittedAt: string;
  nameOf: (id: string | null | undefined) => string;
  deadlines?: Record<string, { dueAt: string | null; breached: boolean }>;
  /** Down the card at every width (the side panel). */
  vertical?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const [now] = useState(() => Date.now());
  const { instance, steps, decisions } = approval;
  const latestRound = Math.max(1, ...steps.map((s) => s.round));
  const first = (id: string) => nameOf(id).split(' ')[0] ?? '';
  const ago = (at: string) => waited(now - Date.parse(at), lng);
  const lastBy = (id: string) => [...decisions].reverse().find((d) => d.actor_id === id || d.on_behalf_of === id);

  const stepOf = (key: string) =>
    [...steps].reverse().find((s) => s.stage_key === key && s.round === latestRound) ?? [...steps].reverse().find((s) => s.stage_key === key);
  const ended = instance.state === 'rejected' || instance.state === 'cancelled';
  // The first stage still to come is "Next"; the ones after it simply wait.
  const nextKey = ended ? null : instance.stages.find((st) => (stepOf(st.key)?.state ?? 'pending') === 'pending')?.key;
  const rows = instance.stages.map((stage, i) => {
    const step = stepOf(stage.key);
    const status = step?.state ?? 'pending';
    const name = (lng === 'ar' && stage.nameAr) || stage.name;
    const people = step ? step.approvers.map((a) => a.user_id) : stage.approvers;
    const mine = approval.myPendingStep?.stageKey === stage.key && status === 'open';
    let tone: Tone;
    let title = name;
    let sub = people.map(first).join(' · ');
    if (status === 'approved' || status === 'rejected' || status === 'returned') {
      tone = status === 'approved' ? 'done' : status === 'rejected' ? 'bad' : 'back';
      const by = step!.approvers.filter((a) => !a.pending).map((a) => a.user_id);
      const d = by.map(lastBy).find(Boolean);
      sub = [by.map(first).join(' · '), d && ago(d.decided_at)].filter(Boolean).join(lng === 'ar' ? '، ' : ', ');
    } else if (status === 'open') {
      tone = 'now';
      if (mine) {
        title = t('request.path.you');
        sub = name;
      } else if (deadlines[stage.key]?.dueAt) {
        sub = `${sub} · ${t('request.path.due', { date: formatDateTime(deadlines[stage.key]!.dueAt, lng) })}`;
      }
    } else if (status === 'cancelled' || status === 'skipped') {
      tone = 'off';
      sub = t(status === 'cancelled' ? 'approval.stageCancelled' : 'approval.stageSkipped');
    } else {
      tone = 'next';
      if (stage.key === nextKey) sub = t('request.path.next');
    }
    return { key: stage.key, n: i + 2, tone, title, sub, status, mine };
  });

  return (
    <ol className={classes.path} data-vertical={vertical || undefined}>
      <Step n={1} tone="done" title={t('request.path.submitted')} sub={`${first(requester)}${lng === 'ar' ? '، ' : ', '}${ago(submittedAt)}`} />
      {rows.map((r) => (
        <Step key={r.key} n={r.n} tone={r.tone} title={r.title} sub={r.sub} current={r.status === 'open'} statusLabel={t(`request.path.state.${r.tone}`)} />
      ))}
    </ol>
  );
}

function Step({ n, tone, title, sub, current, statusLabel }: { n: number; tone: Tone; title: string; sub: string; current?: boolean; statusLabel?: string }) {
  const icon =
    tone === 'done' ? (
      <IconCheck size={16} stroke={2.5} />
    ) : tone === 'bad' ? (
      <IconX size={16} stroke={2.5} />
    ) : tone === 'back' ? (
      <IconCornerUpLeft size={16} />
    ) : tone === 'off' ? (
      <IconMinus size={16} />
    ) : (
      n
    );
  return (
    <li className={classes.step} data-tone={tone} aria-current={current ? 'step' : undefined}>
      <span className={classes.dot} aria-hidden>
        {icon}
      </span>
      <span className={classes.label}>
        <span className={classes.title}>
          <bdi>{title}</bdi>
          {statusLabel && <span className={classes.srOnly}> ({statusLabel})</span>}
        </span>
        <span className={classes.sub}>
          <bdi>{sub}</bdi>
        </span>
      </span>
    </li>
  );
}
