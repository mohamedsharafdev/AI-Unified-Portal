import { Badge, Group, Stack, Text, Timeline } from '@mantine/core';
import { IconCheck, IconClock, IconCornerUpLeft, IconMinus, IconX } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApprovalView } from '../../api/types';
import { formatDateTime } from '../../app/format';
import classes from './ApprovalTimeline.module.css';

const STEP_LOOK: Record<string, { color: string; icon: ReactNode; key: string }> = {
  approved: {
    color: 'green',
    icon: <IconCheck size={14} />,
    key: 'approval.stageApproved',
  },
  rejected: {
    color: 'red',
    icon: <IconX size={14} />,
    key: 'approval.stageRejected',
  },
  returned: {
    color: 'yellow',
    icon: <IconCornerUpLeft size={14} />,
    key: 'approval.stageReturned',
  },
  cancelled: {
    color: 'sand',
    icon: <IconMinus size={14} />,
    key: 'approval.stageCancelled',
  },
  open: {
    color: 'brand',
    icon: <IconClock size={14} />,
    key: 'approval.stageOpen',
  },
  pending: { color: 'sand', icon: null, key: 'approval.stagePending' },
};

/** Stages of the request's frozen approval, their outcome, and every decision with its comment. */
export function ApprovalTimeline({
  approval,
  nameOf,
  deadlines = {},
}: {
  approval: ApprovalView;
  nameOf: (id: string | null | undefined) => string;
  /** Open stages' SLA deadline (from the SLA engine), by stage key. */
  deadlines?: Record<string, { dueAt: string | null; breached: boolean }>;
}) {
  const { t, i18n } = useTranslation();
  const { instance, steps, decisions } = approval;
  const latestRound = Math.max(1, ...steps.map((s) => s.round));
  const stageRows = instance.stages.map((stage) => {
    const step =
      [...steps].reverse().find((s) => s.stage_key === stage.key && s.round === latestRound) ?? [...steps].reverse().find((s) => s.stage_key === stage.key);
    const status = step?.state ?? 'pending';
    const approvers = step ? step.approvers.map((a) => a.user_id) : stage.approvers;
    return { stage, status, approvers };
  });
  const active = stageRows.findLastIndex((r) => r.status !== 'pending');

  return (
    <Stack gap="lg">
      <Timeline active={active} bulletSize={24} lineWidth={2} color="brand">
        {stageRows.map(({ stage, status, approvers }) => {
          const look = STEP_LOOK[status] ?? STEP_LOOK.pending!;
          return (
            <Timeline.Item
              key={stage.key}
              bullet={look.icon}
              color={look.color}
              title={
                <Group gap="xs" justify="space-between" wrap="nowrap">
                  <Text fw={500}>{(i18n.language === 'ar' && stage.nameAr) || stage.name}</Text>
                  <Badge color={look.color} size="sm">
                    {t(look.key)}
                  </Badge>
                </Group>
              }
            >
              <Text size="sm" c="var(--app-text-muted)">
                {approvers.map((id) => nameOf(id)).join(' · ')}
              </Text>
              {approvers.length > 1 && (
                <Text size="xs" c="var(--app-text-muted)">
                  {stage.rule === 'all' ? t('approval.allOf') : t('approval.anyOf')}
                </Text>
              )}
              {status === 'open' && deadlines[stage.key]?.dueAt && (
                <Text size="xs" c={deadlines[stage.key]!.breached ? 'red' : 'var(--app-text-muted)'} fw={deadlines[stage.key]!.breached ? 600 : undefined}>
                  {t(deadlines[stage.key]!.breached ? 'approval.overdueSince' : 'approval.dueBy', {
                    date: formatDateTime(deadlines[stage.key]!.dueAt, i18n.language),
                  })}
                </Text>
              )}
            </Timeline.Item>
          );
        })}
      </Timeline>
      {decisions.length > 0 && (
        <Stack gap="sm" component="ol" className={classes.decisions}>
          {decisions.map((d, i) => {
            const verb = t(`approval.decision.${d.decision}`, {
              defaultValue: d.decision,
            });
            return (
              <li key={`${d.decided_at}-${i}`} className={classes.decision}>
                <Text size="sm" fw={500}>
                  {d.on_behalf_of
                    ? t('approval.decisionFor', {
                        actor: nameOf(d.actor_id),
                        principal: nameOf(d.on_behalf_of),
                        decision: verb,
                      })
                    : t('approval.decisionBy', {
                        actor: nameOf(d.actor_id),
                        decision: verb,
                      })}
                </Text>
                <Text size="xs" c="var(--app-text-muted)">
                  {formatDateTime(d.decided_at, i18n.language)}
                </Text>
                {d.comment && (
                  <Text size="sm" mt={4} className={classes.comment}>
                    <bdi>{d.comment}</bdi>
                  </Text>
                )}
              </li>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}
